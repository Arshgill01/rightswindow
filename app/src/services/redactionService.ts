import {
  CHANNELS,
  TERRITORIES,
  type AssetUsageRecord,
  type AuditEventRecord,
  type CampaignClearanceSummary,
  type CampaignSnapshot,
  type DriftAlertSummary,
  type Id,
  type LaunchClearanceEvaluation,
  type MinCostSwapPlan,
  type RevocationSimulationResult,
  type RightsRiderAuditResult,
  type RightsViolation,
  type SlipSimulationResult,
  type StagedRemediationDraft,
} from '../domain/rightswindow/types';
import type {
  CampaignViewPayload,
  JiraIssueLiveStatus,
  ReplayFramePayload,
} from '../handlers/resolverContract';

export const REDACTION_LABEL = '[Restricted Launch]' as const;

/**
 * Standard domain enum labels excluded from global free-text regex scrubbing so
 * a short restricted launchCode (e.g. "EU", "US", "UK") never corrupts public
 * territory/channel labels in other launches while structural fields still redact.
 */
const RESERVED_DOMAIN_ENUM_TOKENS = new Set<string>([
  ...TERRITORIES,
  ...CHANNELS,
  'CLEARED',
  'BLOCKED',
  'UNSIGNED',
  'REVOKED',
]);

function redactLeadingLaunchCodePath(
  pathText: string,
  launchCode: string | undefined,
  isRestricted: boolean,
  ctx: RedactionContext,
): string {
  const scrubbedPrefix =
    isRestricted && launchCode
      ? pathText.replace(
          new RegExp(`^${escapeRegex(launchCode)}(?=\\s*(?:→|->))`),
          REDACTION_LABEL,
        )
      : pathText;
  return redactText(scrubbedPrefix, ctx);
}

export interface RedactionContext {
  restrictedLaunchIds: Set<string>;
  /** Deterministic opaque alias (e.g. "restricted-launch-1") for each restricted launch ID. */
  launchIdAliases: Map<string, string>;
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

function aliasLaunchId(launchId: Id, ctx: RedactionContext): Id {
  return ctx.launchIdAliases.get(launchId) ?? launchId;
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
  const launchIdAliases = new Map<string, string>();
  const restrictedIssueKeys = new Set<string>();
  const restrictedIssueIds = new Set<string>();
  const tokens: string[] = [];

  const restrictedLaunches = snapshot.launches
    .filter((launch) => {
      if (!launch.jiraIssueKey) return false;
      const status = liveJiraIssues[launch.jiraIssueKey];
      return status?.accessible !== true;
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  let aliasCounter = 1;
  for (const launch of restrictedLaunches) {
    restrictedLaunchIds.add(launch.id);
    // Assign opaque alias whenever launch.id could leak a Jira key (or consistently for all restricted launches)
    const shouldAliasId =
      launch.id === launch.jiraIssueKey ||
      launch.id === launch.launchCode ||
      /^[A-Z][A-Z0-9_]{1,19}-\d+$/.test(launch.id);
    if (shouldAliasId) {
      launchIdAliases.set(launch.id, `restricted-launch-${aliasCounter++}`);
    }

    if (launch.jiraIssueKey) {
      restrictedIssueKeys.add(launch.jiraIssueKey);
      tokens.push(launch.jiraIssueKey);
    }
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
    if (
      launch.launchCode &&
      launch.launchCode.trim().length >= 2 &&
      !RESERVED_DOMAIN_ENUM_TOKENS.has(launch.launchCode.trim().toUpperCase())
    ) {
      tokens.push(launch.launchCode.trim());
    }
  }

  return {
    restrictedLaunchIds,
    launchIdAliases,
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
    description: redactText(snapshot.description, ctx),
    assets: snapshot.assets.map((a) =>
      a.notes ? { ...a, notes: redactText(a.notes, ctx) } : a,
    ),
    deliverables: snapshot.deliverables.map((d) =>
      d.notes ? { ...d, notes: redactText(d.notes, ctx) } : d,
    ),
    launches: snapshot.launches.map((launch) => {
      const remappedDeps = launch.dependsOnLaunchIds.map((depId) => aliasLaunchId(depId, ctx));
      if (!ctx.restrictedLaunchIds.has(launch.id)) {
        return {
          ...launch,
          dependsOnLaunchIds: remappedDeps,
        };
      }
      return {
        ...launch,
        id: aliasLaunchId(launch.id, ctx),
        launchCode: REDACTION_LABEL,
        name: REDACTION_LABEL,
        jiraIssueId: undefined,
        jiraIssueKey: REDACTION_LABEL,
        jiraSummary: REDACTION_LABEL,
        dependsOnLaunchIds: remappedDeps,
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
  const safeKeyByIssueKey = new Map<string, string>();
  for (const launch of snapshot.launches) {
    if (launch.jiraIssueKey) {
      safeKeyByIssueKey.set(launch.jiraIssueKey, aliasLaunchId(launch.id, ctx));
    }
  }

  for (const [key, status] of Object.entries(liveJiraIssues)) {
    if (status.accessible && !ctx.restrictedIssueKeys.has(key)) {
      result[key] = status;
      continue;
    }
    // Never leak private Jira key or numeric issueId in map keys or fields
    const safeKey = safeKeyByIssueKey.get(key) ?? `restricted-${Object.keys(result).length + 1}`;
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
  const aliasedLaunchId = aliasLaunchId(v.launchId, ctx);
  const safeIdPrefix =
    isRestricted && v.id.startsWith(`${v.launchId}:`)
      ? `${aliasedLaunchId}:${v.id.slice(v.launchId.length + 1)}`
      : v.id;
  return {
    ...v,
    id: redactText(safeIdPrefix, ctx),
    launchId: aliasedLaunchId,
    deliverableId: aliasLaunchId(v.deliverableId, ctx),
    reason: redactText(v.reason, ctx),
    witness: {
      ...v.witness,
      launchId: aliasLaunchId(v.witness.launchId, ctx),
      launchCode: isRestricted ? REDACTION_LABEL : redactText(v.witness.launchCode, ctx),
      formattedPath: redactLeadingLaunchCodePath(
        v.witness.formattedPath,
        v.witness.launchCode,
        isRestricted,
        ctx,
      ),
    },
  };
}

export function redactLaunchEvaluation(
  evaluation: LaunchClearanceEvaluation,
  ctx: RedactionContext,
): LaunchClearanceEvaluation {
  if (ctx.restrictedLaunchIds.size === 0) return evaluation;
  const isRestricted = ctx.restrictedLaunchIds.has(evaluation.launchId);
  const aliasedId = aliasLaunchId(evaluation.launchId, ctx);

  let canonicalPayload = evaluation.certificate.canonicalPayload;
  if (isRestricted) {
    canonicalPayload = canonicalPayload
      .replace(`"launchId":${JSON.stringify(evaluation.launchId)}`, `"launchId":${JSON.stringify(aliasedId)}`)
      .replace(`"launchCode":${JSON.stringify(evaluation.launchCode)}`, `"launchCode":${JSON.stringify(REDACTION_LABEL)}`);
    if (evaluation.certificate.jiraIssueKey) {
      canonicalPayload = canonicalPayload.replace(
        `"jiraIssueKey":${JSON.stringify(evaluation.certificate.jiraIssueKey)}`,
        `"jiraIssueKey":${JSON.stringify(REDACTION_LABEL)}`,
      );
    }
  }

  return {
    ...evaluation,
    launchId: aliasedId,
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
      launchId: aliasedId,
      launchCode: isRestricted ? REDACTION_LABEL : redactText(evaluation.certificate.launchCode, ctx),
      jiraIssueKey: isRestricted
        ? REDACTION_LABEL
        : evaluation.certificate.jiraIssueKey
          ? redactText(evaluation.certificate.jiraIssueKey, ctx)
          : undefined,
      canonicalPayload: redactText(canonicalPayload, ctx),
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
    const safeId = aliasLaunchId(launchId, ctx);
    nextEvals[safeId] = redactLaunchEvaluation(ev, ctx);
  }

  const nextUsage: Record<string, AssetUsageRecord> = {};
  for (const [assetId, rec] of Object.entries(summary.assetUsageIndex)) {
    nextUsage[assetId] = {
      ...rec,
      launchIds: rec.launchIds.map((id) => aliasLaunchId(id, ctx)),
      blockedLaunchIds: rec.blockedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    };
  }

  return {
    ...summary,
    launchEvaluations: nextEvals,
    assetUsageIndex: nextUsage,
  };
}

export function redactMinCostSwapPlan(
  plan: MinCostSwapPlan,
  ctx: RedactionContext,
): MinCostSwapPlan {
  if (ctx.restrictedLaunchIds.size === 0) return plan;

  return {
    ...plan,
    targetLaunchIds: plan.targetLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    initialBlockedLaunchIds: plan.initialBlockedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    comparisonSummary: redactText(plan.comparisonSummary, ctx),
    bestSwapPlan: {
      ...plan.bestSwapPlan,
      restoredLaunchIds: plan.bestSwapPlan.restoredLaunchIds.map((id) => aliasLaunchId(id, ctx)),
      remainingBlockedLaunchIds: plan.bestSwapPlan.remainingBlockedLaunchIds.map((id) =>
        aliasLaunchId(id, ctx),
      ),
      swaps: plan.bestSwapPlan.swaps.map((s) => ({
        ...s,
        restoredLaunchIds: s.restoredLaunchIds.map((id) => aliasLaunchId(id, ctx)),
      })),
      summary: redactText(plan.bestSwapPlan.summary, ctx),
    },
    bestCarveOutPlan: {
      ...plan.bestCarveOutPlan,
      summary: redactText(plan.bestCarveOutPlan.summary, ctx),
      slices: plan.bestCarveOutPlan.slices.map((s) => ({
        ...s,
        launchId: aliasLaunchId(s.launchId, ctx),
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
    anchorLaunchId: aliasLaunchId(sim.anchorLaunchId, ctx),
    anchorLaunchCode: ctx.restrictedLaunchIds.has(sim.anchorLaunchId)
      ? REDACTION_LABEL
      : redactText(sim.anchorLaunchCode, ctx),
    affectedLaunchIds: sim.affectedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    newlyBlockedLaunchIds: sim.newlyBlockedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    alreadyBlockedLaunchIds: sim.alreadyBlockedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    stillClearedLaunchIds: sim.stillClearedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    tripwireAssets: sim.tripwireAssets.map((t) => ({
      ...t,
      triggeredLaunchIds: t.triggeredLaunchIds.map((id) => aliasLaunchId(id, ctx)),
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
        launchId: aliasLaunchId(d.launchId, ctx),
        cascadedFromLaunchId: d.cascadedFromLaunchId
          ? aliasLaunchId(d.cascadedFromLaunchId, ctx)
          : undefined,
        launchCode: restricted ? REDACTION_LABEL : redactText(d.launchCode, ctx),
        jiraIssueKey: restricted
          ? REDACTION_LABEL
          : d.jiraIssueKey
            ? redactText(d.jiraIssueKey, ctx)
            : undefined,
        primaryWitnessPath: redactLeadingLaunchCodePath(
          d.primaryWitnessPath,
          d.launchCode,
          restricted,
          ctx,
        ),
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
    newlyBlockedLaunchIds: sim.newlyBlockedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    totalBlockedLaunchIds: sim.totalBlockedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    launchDeltas: sim.launchDeltas.map((d) => {
      const restricted = ctx.restrictedLaunchIds.has(d.launchId);
      return {
        ...d,
        launchId: aliasLaunchId(d.launchId, ctx),
        cascadedFromLaunchId: d.cascadedFromLaunchId
          ? aliasLaunchId(d.cascadedFromLaunchId, ctx)
          : undefined,
        launchCode: restricted ? REDACTION_LABEL : redactText(d.launchCode, ctx),
        jiraIssueKey: restricted
          ? REDACTION_LABEL
          : d.jiraIssueKey
            ? redactText(d.jiraIssueKey, ctx)
            : undefined,
        primaryWitnessPath: redactLeadingLaunchCodePath(
          d.primaryWitnessPath,
          d.launchCode,
          restricted,
          ctx,
        ),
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
    newlyBlockedLaunchIds: audit.newlyBlockedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    newlyClearedLaunchIds: audit.newlyClearedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    clauseFindings: audit.clauseFindings.map((f) => ({
      ...f,
      impactedLaunchIds: f.impactedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
      newlyBlockedLaunchIds: f.newlyBlockedLaunchIds.map((id) => aliasLaunchId(id, ctx)),
      clauseText: redactText(f.clauseText, ctx),
      validationError: f.validationError ? redactText(f.validationError, ctx) : undefined,
    })),
    launchDeltas: audit.launchDeltas.map((d) => {
      const restricted = ctx.restrictedLaunchIds.has(d.launchId);
      return {
        ...d,
        launchId: aliasLaunchId(d.launchId, ctx),
        cascadedFromLaunchId: d.cascadedFromLaunchId
          ? aliasLaunchId(d.cascadedFromLaunchId, ctx)
          : undefined,
        launchCode: restricted ? REDACTION_LABEL : redactText(d.launchCode, ctx),
        jiraIssueKey: restricted
          ? REDACTION_LABEL
          : d.jiraIssueKey
            ? redactText(d.jiraIssueKey, ctx)
            : undefined,
        primaryWitnessPath: redactLeadingLaunchCodePath(
          d.primaryWitnessPath,
          d.launchCode,
          restricted,
          ctx,
        ),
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
      entityId:
        ctx.restrictedIssueKeys.has(d.entityId) || ctx.restrictedLaunchIds.has(d.entityId)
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
      launchId: a.launchId ? aliasLaunchId(a.launchId, ctx) : undefined,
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
    targetLaunchIds: d.targetLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    swaps: d.swaps.map((s) => ({
      ...s,
      restoredLaunchIds: s.restoredLaunchIds.map((id) => aliasLaunchId(id, ctx)),
    })),
    rationale: redactText(d.rationale, ctx),
    issueKey: d.issueKey
      ? ctx.restrictedIssueKeys.has(d.issueKey)
        ? REDACTION_LABEL
        : redactText(d.issueKey, ctx)
      : undefined,
    carveOuts: d.carveOuts.map((c) => ({
      ...c,
      launchId: aliasLaunchId(c.launchId, ctx),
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
