import type {
  AuditEventRecord,
  CampaignClearanceSummary,
  CampaignSnapshot,
  DriftAlertSummary,
  LaunchClearanceEvaluation,
  MinCostSwapPlan,
  RevocationSimulationResult,
  RightsRiderAuditResult,
  RightsViolation,
  SlipSimulationResult,
  StagedRemediationDraft,
} from '../domain/rightswindow/types';
import type {
  CampaignViewPayload,
  JiraIssueLiveStatus,
  ReplayFramePayload,
} from '../handlers/resolverContract';

export const REDACTION_LABEL = '[Restricted Launch]' as const;

export interface RedactionContext {
  restrictedLaunchIds: Set<string>;
  restrictedIssueKeys: Set<string>;
  restrictedIssueIds: Set<string>;
  tokens: string[];
  regex: RegExp | null;
}

export function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compiles a single word-boundary regex for all sensitive tokens, sorted
 * longest-first so e.g. "MKT-1" NEVER corrupts "MKT-10" or "MKT-104".
 * NEVER uses naive `.split().join()`.
 */
export function buildWordBoundaryRegex(tokens: string[]): RegExp | null {
  const unique = Array.from(
    new Set(
      tokens
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && t !== REDACTION_LABEL),
    ),
  ).sort((a, b) => b.length - a.length);

  if (unique.length === 0) return null;

  const branches = unique.map((token) => {
    const escaped = escapeRegex(token);
    // Strict token boundary for identifier-like keys/IDs (prevents MKT-1 matching MKT-10)
    if (/^[A-Za-z0-9_-]+$/.test(token)) {
      return `(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`;
    }
    return `(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`;
  });

  return new RegExp(branches.join('|'), 'g');
}

export function redactText(text: string, ctx: RedactionContext): string {
  if (!text || !ctx.regex) return text;
  ctx.regex.lastIndex = 0;
  return text.replace(ctx.regex, REDACTION_LABEL);
}

/**
 * Builds a fail-closed RedactionContext from a CampaignSnapshot + live `asUser()`
 * Jira status map. Any launch bound to a Jira issue that is NOT confirmed
 * `accessible: true` (403, 404, or absent) is treated as restricted.
 */
export function buildRedactionContext(
  snapshot: CampaignSnapshot,
  liveJiraIssues: Record<string, JiraIssueLiveStatus>,
): RedactionContext {
  const restrictedLaunchIds = new Set<string>();
  const restrictedIssueKeys = new Set<string>();
  const restrictedIssueIds = new Set<string>();
  const tokens: string[] = [];

  for (const launch of snapshot.launches) {
    if (!launch.jiraIssueKey) continue;
    const status = liveJiraIssues[launch.jiraIssueKey];
    const isAccessible = status?.accessible === true;
    if (isAccessible) continue;

    restrictedLaunchIds.add(launch.id);
    restrictedIssueKeys.add(launch.jiraIssueKey);
    tokens.push(launch.jiraIssueKey);

    if (launch.jiraIssueId && launch.jiraIssueId.length >= 3) {
      restrictedIssueIds.add(launch.jiraIssueId);
      tokens.push(launch.jiraIssueId);
    }
    if (launch.jiraSummary && launch.jiraSummary.trim().length >= 3) {
      tokens.push(launch.jiraSummary.trim());
    }
    if (launch.name && launch.name.trim().length >= 3) {
      tokens.push(launch.name.trim());
    }
    if (launch.launchCode && launch.launchCode.trim().length >= 2) {
      tokens.push(launch.launchCode.trim());
    }
  }

  return {
    restrictedLaunchIds,
    restrictedIssueKeys,
    restrictedIssueIds,
    tokens,
    regex: buildWordBoundaryRegex(tokens),
  };
}

export function redactSnapshot(
  snapshot: CampaignSnapshot,
  ctx: RedactionContext,
): CampaignSnapshot {
  if (ctx.restrictedLaunchIds.size === 0) return snapshot;

  return {
    ...snapshot,
    launches: snapshot.launches.map((launch) => {
      if (!ctx.restrictedLaunchIds.has(launch.id)) return launch;
      return {
        ...launch,
        launchCode: REDACTION_LABEL,
        name: REDACTION_LABEL,
        jiraIssueId: undefined,
        jiraIssueKey: REDACTION_LABEL,
        jiraSummary: REDACTION_LABEL,
        seededAgencyRiderText: launch.seededAgencyRiderText ? REDACTION_LABEL : undefined,
        ownerDisplayName: undefined,
      };
    }),
  };
}

export function redactLiveJiraIssues(
  snapshot: CampaignSnapshot,
  liveJiraIssues: Record<string, JiraIssueLiveStatus>,
  ctx: RedactionContext,
): Record<string, JiraIssueLiveStatus> {
  const result: Record<string, JiraIssueLiveStatus> = {};
  const launchIdByIssueKey = new Map<string, string>();
  for (const launch of snapshot.launches) {
    if (launch.jiraIssueKey) {
      launchIdByIssueKey.set(launch.jiraIssueKey, launch.id);
    }
  }

  for (const [key, status] of Object.entries(liveJiraIssues)) {
    if (status.accessible && !ctx.restrictedIssueKeys.has(key)) {
      result[key] = status;
      continue;
    }
    // Never leak private Jira key or numeric issueId in map keys or fields
    const safeKey = launchIdByIssueKey.get(key) ?? `restricted-${Object.keys(result).length + 1}`;
    result[safeKey] = {
      issueId: '',
      issueKey: REDACTION_LABEL,
      summary: REDACTION_LABEL,
      statusName: 'Restricted',
      statusCategoryKey: 'undefined',
      dueDate: null,
      accessible: false,
      errorCode: 'FORBIDDEN',
    };
  }
  return result;
}

function redactViolation(v: RightsViolation, ctx: RedactionContext): RightsViolation {
  const isRestricted = ctx.restrictedLaunchIds.has(v.launchId);
  return {
    ...v,
    reason: redactText(v.reason, ctx),
    witness: {
      ...v.witness,
      launchCode: isRestricted ? REDACTION_LABEL : redactText(v.witness.launchCode, ctx),
      formattedPath: redactText(v.witness.formattedPath, ctx),
    },
  };
}

export function redactLaunchEvaluation(
  evaluation: LaunchClearanceEvaluation,
  ctx: RedactionContext,
): LaunchClearanceEvaluation {
  if (ctx.restrictedLaunchIds.size === 0) return evaluation;
  const isRestricted = ctx.restrictedLaunchIds.has(evaluation.launchId);

  return {
    ...evaluation,
    launchCode: isRestricted ? REDACTION_LABEL : redactText(evaluation.launchCode, ctx),
    jiraIssueKey: isRestricted
      ? REDACTION_LABEL
      : evaluation.jiraIssueKey
        ? redactText(evaluation.jiraIssueKey, ctx)
        : undefined,
    violations: evaluation.violations.map((v) => redactViolation(v, ctx)),
    warnings: evaluation.warnings.map((w) => redactViolation(w, ctx)),
    certificate: {
      ...evaluation.certificate,
      launchCode: isRestricted ? REDACTION_LABEL : redactText(evaluation.certificate.launchCode, ctx),
      jiraIssueKey: isRestricted
        ? REDACTION_LABEL
        : evaluation.certificate.jiraIssueKey
          ? redactText(evaluation.certificate.jiraIssueKey, ctx)
          : undefined,
      canonicalPayload: redactText(evaluation.certificate.canonicalPayload, ctx),
    },
    workflowGate: {
      ...evaluation.workflowGate,
      reason: redactText(evaluation.workflowGate.reason, ctx),
    },
  };
}

export function redactClearanceSummary(
  summary: CampaignClearanceSummary,
  ctx: RedactionContext,
): CampaignClearanceSummary {
  if (ctx.restrictedLaunchIds.size === 0) return summary;

  const nextEvals: Record<string, LaunchClearanceEvaluation> = {};
  for (const [launchId, ev] of Object.entries(summary.launchEvaluations)) {
    nextEvals[launchId] = redactLaunchEvaluation(ev, ctx);
  }
  return {
    ...summary,
    launchEvaluations: nextEvals,
  };
}

export function redactMinCostSwapPlan(
  plan: MinCostSwapPlan,
  ctx: RedactionContext,
): MinCostSwapPlan {
  if (ctx.restrictedLaunchIds.size === 0) return plan;

  return {
    ...plan,
    comparisonSummary: redactText(plan.comparisonSummary, ctx),
    bestSwapPlan: {
      ...plan.bestSwapPlan,
      summary: redactText(plan.bestSwapPlan.summary, ctx),
    },
    bestCarveOutPlan: {
      ...plan.bestCarveOutPlan,
      summary: redactText(plan.bestCarveOutPlan.summary, ctx),
      slices: plan.bestCarveOutPlan.slices.map((s) => ({
        ...s,
        launchCode: ctx.restrictedLaunchIds.has(s.launchId)
          ? REDACTION_LABEL
          : redactText(s.launchCode, ctx),
        reason: redactText(s.reason, ctx),
      })),
    },
  };
}

export function redactSlipSimulation(
  sim: SlipSimulationResult,
  ctx: RedactionContext,
): SlipSimulationResult {
  if (ctx.restrictedLaunchIds.size === 0) return sim;

  return {
    ...sim,
    anchorLaunchCode: ctx.restrictedLaunchIds.has(sim.anchorLaunchId)
      ? REDACTION_LABEL
      : redactText(sim.anchorLaunchCode, ctx),
    tripwireAssets: sim.tripwireAssets.map((t) => ({
      ...t,
      triggeredLaunchCodes: t.triggeredLaunchCodes.map((code, idx) =>
        ctx.restrictedLaunchIds.has(t.triggeredLaunchIds[idx])
          ? REDACTION_LABEL
          : redactText(code, ctx),
      ),
      witnessPath: redactText(t.witnessPath, ctx),
    })),
    launchDeltas: sim.launchDeltas.map((d) => {
      const restricted = ctx.restrictedLaunchIds.has(d.launchId);
      return {
        ...d,
        launchCode: restricted ? REDACTION_LABEL : redactText(d.launchCode, ctx),
        jiraIssueKey: restricted
          ? REDACTION_LABEL
          : d.jiraIssueKey
            ? redactText(d.jiraIssueKey, ctx)
            : undefined,
        primaryWitnessPath: redactText(d.primaryWitnessPath, ctx),
      };
    }),
    recommendedSwapPlan: sim.recommendedSwapPlan
      ? redactMinCostSwapPlan(sim.recommendedSwapPlan, ctx)
      : undefined,
    summary: redactText(sim.summary, ctx),
  };
}

export function redactRevocationSimulation(
  sim: RevocationSimulationResult,
  ctx: RedactionContext,
): RevocationSimulationResult {
  if (ctx.restrictedLaunchIds.size === 0) return sim;

  return {
    ...sim,
    revocationDescription: redactText(sim.revocationDescription, ctx),
    launchDeltas: sim.launchDeltas.map((d) => {
      const restricted = ctx.restrictedLaunchIds.has(d.launchId);
      return {
        ...d,
        launchCode: restricted ? REDACTION_LABEL : redactText(d.launchCode, ctx),
        jiraIssueKey: restricted
          ? REDACTION_LABEL
          : d.jiraIssueKey
            ? redactText(d.jiraIssueKey, ctx)
            : undefined,
        primaryWitnessPath: redactText(d.primaryWitnessPath, ctx),
      };
    }),
    recommendedSwapPlan: sim.recommendedSwapPlan
      ? redactMinCostSwapPlan(sim.recommendedSwapPlan, ctx)
      : undefined,
    summary: redactText(sim.summary, ctx),
  };
}

export function redactRiderAuditResult(
  audit: RightsRiderAuditResult,
  ctx: RedactionContext,
): RightsRiderAuditResult {
  if (ctx.restrictedLaunchIds.size === 0) return audit;

  return {
    ...audit,
    launchKeyOrId: audit.launchKeyOrId ? redactText(audit.launchKeyOrId, ctx) : undefined,
    riderSourceText: redactText(audit.riderSourceText, ctx),
    clauseFindings: audit.clauseFindings.map((f) => ({
      ...f,
      clauseText: redactText(f.clauseText, ctx),
      validationError: f.validationError ? redactText(f.validationError, ctx) : undefined,
    })),
    launchDeltas: audit.launchDeltas.map((d) => {
      const restricted = ctx.restrictedLaunchIds.has(d.launchId);
      return {
        ...d,
        launchCode: restricted ? REDACTION_LABEL : redactText(d.launchCode, ctx),
        jiraIssueKey: restricted
          ? REDACTION_LABEL
          : d.jiraIssueKey
            ? redactText(d.jiraIssueKey, ctx)
            : undefined,
        primaryWitnessPath: redactText(d.primaryWitnessPath, ctx),
      };
    }),
    recommendedSwapPlan: audit.recommendedSwapPlan
      ? redactMinCostSwapPlan(audit.recommendedSwapPlan, ctx)
      : undefined,
    summary: redactText(audit.summary, ctx),
  };
}

export function redactAuditEvents(
  events: AuditEventRecord[],
  ctx: RedactionContext,
): AuditEventRecord[] {
  if (ctx.restrictedLaunchIds.size === 0) return events;

  return events.map((ev) => ({
    ...ev,
    summary: redactText(ev.summary, ctx),
    deltas: ev.deltas.map((d) => ({
      ...d,
      entityId: ctx.restrictedIssueKeys.has(d.entityId)
        ? REDACTION_LABEL
        : redactText(d.entityId, ctx),
      before: d.before !== undefined ? redactText(d.before, ctx) : undefined,
      after: d.after !== undefined ? redactText(d.after, ctx) : undefined,
    })),
    snapshotAfter: ev.snapshotAfter ? redactSnapshot(ev.snapshotAfter, ctx) : undefined,
  }));
}

export function redactDriftAlerts(
  alerts: DriftAlertSummary[],
  ctx: RedactionContext,
): DriftAlertSummary[] {
  if (ctx.restrictedLaunchIds.size === 0) return alerts;

  return alerts.map((a) => {
    const isRestricted =
      (a.launchId !== undefined && ctx.restrictedLaunchIds.has(a.launchId)) ||
      ctx.restrictedIssueKeys.has(a.issueKey);
    return {
      ...a,
      issueKey: isRestricted ? REDACTION_LABEL : redactText(a.issueKey, ctx),
      launchCode: isRestricted
        ? REDACTION_LABEL
        : a.launchCode
          ? redactText(a.launchCode, ctx)
          : undefined,
      summary: redactText(a.summary, ctx),
    };
  });
}

export function redactStagedDrafts(
  drafts: StagedRemediationDraft[],
  ctx: RedactionContext,
): StagedRemediationDraft[] {
  if (ctx.restrictedLaunchIds.size === 0) return drafts;

  return drafts.map((d) => ({
    ...d,
    rationale: redactText(d.rationale, ctx),
    issueKey: d.issueKey
      ? ctx.restrictedIssueKeys.has(d.issueKey)
        ? REDACTION_LABEL
        : redactText(d.issueKey, ctx)
      : undefined,
    carveOuts: d.carveOuts.map((c) => ({
      ...c,
      launchCode: ctx.restrictedLaunchIds.has(c.launchId)
        ? REDACTION_LABEL
        : redactText(c.launchCode, ctx),
      reason: redactText(c.reason, ctx),
    })),
  }));
}

export function redactCampaignViewPayload(
  payload: CampaignViewPayload,
  ctx: RedactionContext,
): CampaignViewPayload {
  if (ctx.restrictedLaunchIds.size === 0) return payload;

  return {
    ...payload,
    snapshot: redactSnapshot(payload.snapshot, ctx),
    clearanceSummary: redactClearanceSummary(payload.clearanceSummary, ctx),
    liveJiraIssues: redactLiveJiraIssues(payload.snapshot, payload.liveJiraIssues, ctx),
    stagedDrafts: redactStagedDrafts(payload.stagedDrafts, ctx),
    activeDriftAlerts: redactDriftAlerts(payload.activeDriftAlerts, ctx),
  };
}

export function redactReplayFramePayload(
  payload: ReplayFramePayload,
  ctx: RedactionContext,
): ReplayFramePayload {
  if (ctx.restrictedLaunchIds.size === 0) return payload;

  return {
    ...payload,
    event: redactAuditEvents([payload.event], ctx)[0],
    snapshot: redactSnapshot(payload.snapshot, ctx),
    clearanceSummary: redactClearanceSummary(payload.clearanceSummary, ctx),
    liveJiraIssues: redactLiveJiraIssues(payload.snapshot, payload.liveJiraIssues, ctx),
    stagedDrafts: redactStagedDrafts(payload.stagedDrafts, ctx),
    activeDriftAlerts: redactDriftAlerts(payload.activeDriftAlerts, ctx),
  };
}
