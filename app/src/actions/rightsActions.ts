import {
  evaluateCampaignClearance,
  isChannel,
  isTerritory,
  type AssetSwapSpec,
  type Channel,
  type RemediationType,
  type RightsRiderAmendment,
  type Territory,
} from '../domain/rightswindow';
import type { McpToolKey } from '../handlers/resolverContract';
import { isNeedsAuthenticationError } from '../services/authErrors';
import {
  buildRedactionContext,
  escapeRegex,
  redactAuditEvents,
  redactDriftAlerts,
  REDACTION_LABEL,
} from '../services/redactionService';
import {
  RightsCommandService,
  type McpToolExecutor,
} from '../services/rightsCommandService';

// ---------------------------------------------------------------------------
// Strict Non-Null Output Sanitization & Forge Action Input Unwrapping
// ---------------------------------------------------------------------------

function extractInputs(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  if (obj.inputs && typeof obj.inputs === 'object') {
    return obj.inputs as Record<string, unknown>;
  }
  if (obj.payload && typeof obj.payload === 'object') {
    return obj.payload as Record<string, unknown>;
  }
  return obj;
}

function asString(val: unknown, fallback = ''): string {
  if (typeof val === 'string') return val;
  if (val === null || val === undefined) return fallback;
  return String(val);
}

function asOptionalString(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function asBoolean(val: unknown, fallback = false): boolean {
  if (typeof val === 'boolean') return val;
  if (val === 'true') return true;
  if (val === 'false') return false;
  return fallback;
}

function formatSwapsSummary(swaps: readonly AssetSwapSpec[]): string {
  if (swaps.length === 0) return 'None';
  return swaps
    .map((s) => `${s.fromAssetCode} -> ${s.toAssetCode} ($${s.swapCostUsd.toLocaleString('en-US')})`)
    .join('; ');
}

const VALID_REMEDIATION_TYPES = new Set<RemediationType>([
  'ASSET_SWAP',
  'TERRITORY_CARVE_OUT',
  'RELEASE_VERIFICATION',
  'DATE_ADJUSTMENT',
]);

// ---------------------------------------------------------------------------
// All 8 Shared Actions (rovo:agent + rovo:skill + rovo:mcp + automation)
// Strict non-null outputs + NEEDS_AUTHENTICATION_ERR rethrow + zero oracles
// ---------------------------------------------------------------------------

export interface RightsActionHandlers {
  listCampaignsAction: (raw?: unknown) => Promise<Record<string, unknown>>;
  evaluateLaunchClearanceAction: (raw?: unknown) => Promise<Record<string, unknown>>;
  simulateDateSlipAction: (raw?: unknown) => Promise<Record<string, unknown>>;
  computeMinCostSwapAction: (raw?: unknown) => Promise<Record<string, unknown>>;
  auditRightsRiderAction: (raw?: unknown) => Promise<Record<string, unknown>>;
  inspectAssetBlastRadiusAction: (raw?: unknown) => Promise<Record<string, unknown>>;
  inspectAuditForensicsAction: (raw?: unknown) => Promise<Record<string, unknown>>;
  stageClearanceRemediationAction: (raw?: unknown) => Promise<Record<string, unknown>>;
  executeToolByKey: McpToolExecutor;
}

export function createRightsActions(service: RightsCommandService): RightsActionHandlers {
  // 1. list-campaigns (GET)
  const listCampaignsAction = async (raw?: unknown) => {
    try {
      const inputs = extractInputs(raw);
      const projectKey = asOptionalString(inputs.projectKey);
      // Enforces asUser() consent & Jira access
      const bootstrap = await service.getBootstrap({ projectKey });
      const filtered = projectKey
        ? bootstrap.campaigns.filter((c) => c.projectKey === projectKey)
        : bootstrap.campaigns;

      const totalMediaAtRiskUsd = filtered.reduce((sum, c) => sum + c.mediaAtRiskUsd, 0);
      const activeCampaignId =
        filtered.find((c) => c.campaignId === bootstrap.activeCampaign?.snapshot.campaignId)
          ?.campaignId ??
        filtered[0]?.campaignId ??
        '';

      const summary =
        filtered.length === 0
          ? 'No RightsWindow campaigns seeded yet. Open RightsWindow Studio to seed a demo campaign.'
          : filtered
              .map(
                (c) =>
                  `${c.campaignId} [${c.projectKey} rev #${c.revision}]: ${c.clearedLaunchCount}/${c.launchCount} cleared, ${c.blockedLaunchCount} blocked, $${c.mediaAtRiskUsd.toLocaleString('en-US')} at risk`,
              )
              .join(' | ');

      return {
        campaignCount: filtered.length,
        activeCampaignId: asString(activeCampaignId),
        totalMediaAtRiskUsd: asNumber(totalMediaAtRiskUsd),
        summary: asString(summary),
      };
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      return {
        campaignCount: 0,
        activeCampaignId: '',
        totalMediaAtRiskUsd: 0,
        summary: 'Unable to list campaigns right now.',
      };
    }
  };

  // 2. evaluate-launch-clearance (GET) — zero restricted-ticket existence oracle
  const evaluateLaunchClearanceAction = async (raw?: unknown) => {
    const opaqueFailClosed = {
      clearanceState: 'UNKNOWN_MISSING_RELEASE',
      isCleared: false,
      mediaBudgetUsd: 0,
      mediaAtRiskUsd: 0,
      blockedAssetIds: '',
      earliestExpiryIso: '',
      primaryWitnessPath: 'Launch not found or access denied.',
      certificateHash: '',
      snapshotRevision: 0,
    };

    try {
      const inputs = extractInputs(raw);
      const issueKeyOrLaunchId = asOptionalString(inputs.issueKeyOrLaunchId);
      if (!issueKeyOrLaunchId) {
        return opaqueFailClosed;
      }

      // Ensure user identity/consent check runs even if campaign lookup fails
      await service.jira.getCurrentUser();
      const campaignId = await service.resolveDefaultCampaignId(
        asOptionalString(inputs.campaignId),
        issueKeyOrLaunchId,
      );
      if (!campaignId) {
        return opaqueFailClosed;
      }

      const evaluation = await service.evaluateLaunch({
        campaignId,
        launchId: issueKeyOrLaunchId,
      });

      return {
        clearanceState: asString(evaluation.clearanceState),
        isCleared: Boolean(evaluation.isCleared),
        mediaBudgetUsd: asNumber(evaluation.mediaBudgetUsd),
        mediaAtRiskUsd: asNumber(evaluation.mediaAtRiskUsd),
        blockedAssetIds: evaluation.blockedAssetIds.join(', '),
        earliestExpiryIso: asString(evaluation.earliestExpiryIso ?? ''),
        primaryWitnessPath: asString(
          evaluation.violations[0]?.witness.formattedPath ??
            `${evaluation.launchCode} -> ALL_PROOFS_VERIFIED`,
        ),
        certificateHash: asString(evaluation.certificate.digestSha256),
        snapshotRevision: asNumber(evaluation.certificate.snapshotRevision),
      };
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      return opaqueFailClosed;
    }
  };

  // 3. simulate-date-slip (GET) — zero existence oracle + follower redaction
  const simulateDateSlipAction = async (raw?: unknown) => {
    const opaqueEmpty = {
      newlyBlockedCount: 0,
      newlyBlockedLaunchKeys: '',
      newlyExposedMediaUsd: 0,
      totalMediaAtRiskUsd: 0,
      tripwireAssetIds: '',
      primaryWitnessPath: 'Launch not found or access denied.',
      recommendedSwapSummary: '',
      snapshotRevision: 0,
    };

    try {
      const inputs = extractInputs(raw);
      const issueKeyOrLaunchId = asOptionalString(inputs.issueKeyOrLaunchId);
      const slipDays = Math.trunc(asNumber(inputs.slipDays, Number.NaN));
      if (!issueKeyOrLaunchId || !Number.isFinite(slipDays)) {
        return opaqueEmpty;
      }

      await service.jira.getCurrentUser();
      const campaignId = await service.resolveDefaultCampaignId(
        asOptionalString(inputs.campaignId),
        issueKeyOrLaunchId,
      );
      if (!campaignId) return opaqueEmpty;

      const sim = await service.simulateDateSlip({
        campaignId,
        launchId: issueKeyOrLaunchId,
        slipDays,
        cascadeDependents:
          inputs.cascadeDependents === undefined ? true : asBoolean(inputs.cascadeDependents, true),
        includeSwapPreview: true,
      });

      const newlyBlockedLabels = sim.launchDeltas
        .filter((d) => d.newlyBlocked)
        .map((d) => d.jiraIssueKey || d.launchCode);

      const recommendedSwapSummary = sim.recommendedSwapPlan
        ? sim.recommendedSwapPlan.bestSwapPlan.swaps.length > 0
          ? `${formatSwapsSummary(sim.recommendedSwapPlan.bestSwapPlan.swaps)} (protects $${sim.recommendedSwapPlan.bestSwapPlan.mediaProtectedUsd.toLocaleString('en-US')})`
          : sim.recommendedSwapPlan.comparisonSummary
        : '';

      return {
        newlyBlockedCount: sim.newlyBlockedLaunchIds.length,
        newlyBlockedLaunchKeys: newlyBlockedLabels.join(', '),
        newlyExposedMediaUsd: asNumber(sim.newlyExposedMediaUsd),
        totalMediaAtRiskUsd: asNumber(sim.totalMediaAtRiskUsd),
        tripwireAssetIds: sim.tripwireAssets.map((t) => t.assetCode).join(', '),
        primaryWitnessPath: asString(
          sim.tripwireAssets[0]?.witnessPath ??
            sim.launchDeltas.find((d) => d.newlyBlocked)?.primaryWitnessPath ??
            '',
        ),
        recommendedSwapSummary: asString(recommendedSwapSummary),
        snapshotRevision: asNumber(sim.snapshotRevision),
      };
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      return opaqueEmpty;
    }
  };

  // 4. compute-min-cost-swap (GET) — exact B&B swap vs carve-out
  const computeMinCostSwapAction = async (raw?: unknown) => {
    const opaqueInfeasible = {
      status: 'INFEASIBLE',
      optimalityProven: false,
      recommendedStrategy: 'INFEASIBLE',
      swapActionsSummary: '',
      totalSwapCostUsd: 0,
      mediaProtectedUsd: 0,
      carveOutMediaLossUsd: 0,
      comparisonSummary: 'Campaign or launch not found or access denied.',
      snapshotRevision: 0,
    };

    try {
      const inputs = extractInputs(raw);
      await service.jira.getCurrentUser();
      const slipLaunchKeyOrId = asOptionalString(inputs.slipLaunchKeyOrId);
      const campaignId = await service.resolveDefaultCampaignId(
        asOptionalString(inputs.campaignId),
        slipLaunchKeyOrId,
      );
      if (!campaignId) return opaqueInfeasible;

      const slipDays =
        inputs.slipDays !== undefined ? Math.trunc(asNumber(inputs.slipDays, 0)) : undefined;
      const maxBudgetUsd =
        inputs.maxBudgetUsd !== undefined ? asNumber(inputs.maxBudgetUsd, Number.NaN) : undefined;

      const plan = await service.computeMinCostSwap({
        campaignId,
        ...(slipLaunchKeyOrId && slipDays !== undefined
          ? {
              slipOverlay: {
                launchId: slipLaunchKeyOrId,
                slipDays,
                cascadeDependents: true,
              },
            }
          : {}),
        allowCarveOut: true,
        ...(maxBudgetUsd !== undefined && Number.isFinite(maxBudgetUsd) ? { maxBudgetUsd } : {}),
      });

      return {
        status: asString(plan.bestSwapPlan.status),
        optimalityProven: Boolean(plan.bestSwapPlan.optimalityProven),
        recommendedStrategy: asString(plan.recommendedStrategy),
        swapActionsSummary: formatSwapsSummary(plan.bestSwapPlan.swaps),
        totalSwapCostUsd: asNumber(plan.bestSwapPlan.totalSwapCostUsd),
        mediaProtectedUsd: asNumber(plan.bestSwapPlan.mediaProtectedUsd),
        carveOutMediaLossUsd: asNumber(plan.bestCarveOutPlan.totalMediaLossUsd),
        comparisonSummary: asString(plan.comparisonSummary),
        snapshotRevision: asNumber(plan.snapshotRevision),
      };
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      return opaqueInfeasible;
    }
  };

  // 5. audit-rights-rider (GET) — structured 4D agency rider audit
  const auditRightsRiderAction = async (raw?: unknown) => {
    const opaqueFail = {
      validClauseCount: 0,
      unparsedOrInvalidClauseCount: 0,
      newlyBlockedLaunchKeys: '',
      deltaMediaAtRiskUsd: 0,
      afterMediaAtRiskUsd: 0,
      recommendedSwapSummary: '',
      summary: 'Campaign or launch not found or access denied.',
      snapshotRevision: 0,
    };

    try {
      const inputs = extractInputs(raw);
      await service.jira.getCurrentUser();
      const launchKeyOrId = asOptionalString(inputs.launchKeyOrId);
      const riderSummary = asString(inputs.riderSummary, '');
      const amendmentsJsonRaw = asString(inputs.amendmentsJson, '[]');

      const campaignId = await service.resolveDefaultCampaignId(
        asOptionalString(inputs.campaignId),
        launchKeyOrId,
      );
      if (!campaignId) return opaqueFail;

      let parsedAmendments: RightsRiderAmendment[] = [];
      try {
        const parsed = JSON.parse(amendmentsJsonRaw);
        if (!Array.isArray(parsed)) {
          return {
            ...opaqueFail,
            unparsedOrInvalidClauseCount: 1,
            summary: 'Fail-closed: amendmentsJson must be a JSON array of RightsRiderAmendment objects.',
          };
        }
        parsedAmendments = parsed as RightsRiderAmendment[];
      } catch {
        return {
          ...opaqueFail,
          unparsedOrInvalidClauseCount: 1,
          summary: 'Fail-closed: amendmentsJson contained malformed JSON.',
        };
      }

      const result = await service.auditRightsRider({
        campaignId,
        riderSourceText: riderSummary,
        amendments: parsedAmendments,
        launchKeyOrId,
        computeRemediation: true,
      });

      const newlyBlockedKeys = result.launchDeltas
        .filter((d) => d.newlyBlocked)
        .map((d) => d.jiraIssueKey || d.launchCode);

      const swapSummary = result.recommendedSwapPlan
        ? result.recommendedSwapPlan.bestSwapPlan.swaps.length > 0
          ? formatSwapsSummary(result.recommendedSwapPlan.bestSwapPlan.swaps)
          : result.recommendedSwapPlan.comparisonSummary
        : '';

      return {
        validClauseCount: asNumber(result.validClauseCount),
        unparsedOrInvalidClauseCount: asNumber(result.unparsedOrInvalidClauseCount),
        newlyBlockedLaunchKeys: newlyBlockedKeys.join(', '),
        deltaMediaAtRiskUsd: asNumber(result.deltaMediaAtRiskUsd),
        afterMediaAtRiskUsd: asNumber(result.afterMediaAtRiskUsd),
        recommendedSwapSummary: asString(swapSummary),
        summary: asString(result.summary),
        snapshotRevision: asNumber(result.snapshotRevision),
      };
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      return opaqueFail;
    }
  };

  // 6. inspect-asset-blast-radius (GET)
  const inspectAssetBlastRadiusAction = async (raw?: unknown) => {
    const emptyRes = (assetId = '', summary = 'Asset or campaign not found or access denied.') => ({
      assetId,
      releaseStatus: 'UNSIGNED',
      impactedDeliverableIds: '',
      impactedLaunchKeys: '',
      totalMediaExposureUsd: 0,
      newlyBlockedIfRevokedCount: 0,
      recommendedSwapSummary: '',
      summary,
      snapshotRevision: 0,
    });

    try {
      const inputs = extractInputs(raw);
      await service.jira.getCurrentUser();
      const assetId = asOptionalString(inputs.assetId);
      if (!assetId) return emptyRes('', 'assetId is required.');

      const campaignId = await service.resolveDefaultCampaignId(asOptionalString(inputs.campaignId));
      if (!campaignId) return emptyRes(assetId);

      const loaded = await service.store.loadCampaign(campaignId);
      if (!loaded) return emptyRes(assetId);

      const asset = loaded.snapshot.assets.find((a) => a.id === assetId || a.code === assetId);
      if (!asset) return emptyRes(assetId);

      if (
        inputs.revokedTerritory !== undefined &&
        inputs.revokedTerritory !== null &&
        inputs.revokedTerritory !== ''
      ) {
        if (
          typeof inputs.revokedTerritory !== 'string' ||
          !isTerritory(inputs.revokedTerritory.trim().toUpperCase())
        ) {
          return emptyRes(
            asset.id,
            `Fail-closed: invalid revokedTerritory "${String(inputs.revokedTerritory)}". Allowed values: US, UK, EU, DACH, APAC, GLOBAL.`,
          );
        }
      }
      if (
        inputs.revokedChannel !== undefined &&
        inputs.revokedChannel !== null &&
        inputs.revokedChannel !== ''
      ) {
        if (
          typeof inputs.revokedChannel !== 'string' ||
          !isChannel(inputs.revokedChannel.trim().toUpperCase())
        ) {
          return emptyRes(
            asset.id,
            `Fail-closed: invalid revokedChannel "${String(inputs.revokedChannel)}". Allowed values: WEB, PAID_SOCIAL, BROADCAST, PRINT, OOH.`,
          );
        }
      }

      const rawTerritory = asOptionalString(inputs.revokedTerritory)?.toUpperCase();
      const rawChannel = asOptionalString(inputs.revokedChannel)?.toUpperCase();
      const revokedTerritories: Territory[] | undefined =
        rawTerritory && isTerritory(rawTerritory) ? [rawTerritory] : undefined;
      const revokedChannels: Channel[] | undefined =
        rawChannel && isChannel(rawChannel) ? [rawChannel] : undefined;

      const sim = await service.simulateRevocation({
        campaignId,
        assetId: asset.id,
        revokedTerritories,
        revokedChannels,
        revokeEntireAsset: !revokedTerritories && !revokedChannels,
        includeSwapPreview: true,
      });

      const liveIssues = await service.jira.getIssuesLiveStatus(
        loaded.snapshot.launches
          .map((l) => l.jiraIssueKey)
          .filter((k): k is string => Boolean(k)),
      );
      const redactionCtx = buildRedactionContext(loaded.snapshot, liveIssues);
      const baseSummary = evaluateCampaignClearance(loaded.snapshot);
      const usage = baseSummary.assetUsageIndex[asset.id];

      const launchById = new Map(loaded.snapshot.launches.map((l) => [l.id, l]));
      const impactedLaunchKeys = (usage?.launchIds ?? []).map((lId) => {
        if (redactionCtx.restrictedLaunchIds.has(lId)) return REDACTION_LABEL;
        const l = launchById.get(lId);
        return l?.jiraIssueKey || l?.launchCode || lId;
      });

      const swapSummary = sim.recommendedSwapPlan
        ? sim.recommendedSwapPlan.bestSwapPlan.swaps.length > 0
          ? formatSwapsSummary(sim.recommendedSwapPlan.bestSwapPlan.swaps)
          : sim.recommendedSwapPlan.comparisonSummary
        : '';

      return {
        assetId: asString(asset.id),
        releaseStatus: asString(asset.releaseStatus),
        impactedDeliverableIds: (usage?.deliverableIds ?? sim.impactedDeliverableIds).join(', '),
        impactedLaunchKeys: impactedLaunchKeys.join(', '),
        totalMediaExposureUsd: asNumber(usage?.totalMediaUsd ?? sim.totalMediaAtRiskUsd),
        newlyBlockedIfRevokedCount: sim.newlyBlockedLaunchIds.length,
        recommendedSwapSummary: asString(swapSummary),
        summary: asString(sim.summary),
        snapshotRevision: asNumber(loaded.snapshot.revision),
      };
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      return emptyRes();
    }
  };

  // 7. inspect-audit-forensics (GET) — ZERO count/existence oracle on issueKey!
  const inspectAuditForensicsAction = async (raw?: unknown) => {
    const opaqueDenied = {
      campaignId: '',
      chainValid: false,
      checkedEventCount: 0,
      headEventHash: '',
      activeDriftAlarmCount: 0,
      driftIssueKeys: '',
      failureSummary: '',
      recentEventSummary: '',
      summary: 'Issue or campaign not found or access denied.',
      snapshotRevision: 0,
    };

    try {
      const inputs = extractInputs(raw);
      await service.jira.getCurrentUser();
      const issueKeyFilter = asOptionalString(inputs.issueKey);
      const maxEvents = Math.min(25, Math.max(1, Math.trunc(asNumber(inputs.maxEvents, 10))));

      // Zero existence/count oracle: when issueKey filter is passed, verify asUser() access FIRST!
      if (issueKeyFilter) {
        const live = await service.jira.getSingleIssueLiveStatus(issueKeyFilter);
        if (!live.accessible) {
          return opaqueDenied;
        }
      }

      const campaignId = await service.resolveDefaultCampaignId(
        asOptionalString(inputs.campaignId),
        issueKeyFilter,
      );
      if (!campaignId) return opaqueDenied;

      const loaded = await service.store.loadCampaign(campaignId);
      if (!loaded) return opaqueDenied;

      // If issueKeyFilter was provided, ensure it belongs to this campaign (otherwise opaque deny)
      if (
        issueKeyFilter &&
        !loaded.snapshot.launches.some(
          (l) => l.jiraIssueKey === issueKeyFilter || l.launchCode === issueKeyFilter,
        )
      ) {
        return opaqueDenied;
      }

      const [events, driftAlerts, liveIssues, verification] = await Promise.all([
        service.store.listAuditEvents(campaignId, { hydrateSnapshots: true }),
        service.store.listDriftAlerts(campaignId),
        service.jira.getIssuesLiveStatus(
          loaded.snapshot.launches
            .map((l) => l.jiraIssueKey)
            .filter((k): k is string => Boolean(k)),
        ),
        service.verifyAuditChain({ campaignId }),
      ]);

      const redactionCtx = buildRedactionContext(loaded.snapshot, liveIssues);
      const redactedEvents = redactAuditEvents(events, redactionCtx);
      const redactedDrifts = redactDriftAlerts(driftAlerts, redactionCtx);

      const scopedDrifts = issueKeyFilter
        ? redactedDrifts.filter(
            (d) => d.issueKey === issueKeyFilter || d.launchCode === issueKeyFilter,
          )
        : redactedDrifts;

      const issueKeyBoundaryRe = issueKeyFilter
        ? new RegExp(`(?<![A-Za-z0-9_-])${escapeRegex(issueKeyFilter)}(?![A-Za-z0-9_-])`)
        : null;

      const scopedEvents = (
        issueKeyFilter && issueKeyBoundaryRe
          ? redactedEvents.filter(
              (e) =>
                issueKeyBoundaryRe.test(e.summary) ||
                e.deltas.some(
                  (d) =>
                    d.entityId === issueKeyFilter ||
                    (typeof d.after === 'string' && issueKeyBoundaryRe.test(d.after)) ||
                    (typeof d.before === 'string' && issueKeyBoundaryRe.test(d.before)),
                ),
            )
          : redactedEvents
      ).slice(-maxEvents);

      const failureSummary = verification.failures
        .map((f) => `#${f.sequence}: ${f.reason}`)
        .join('; ');
      const recentEventSummary = scopedEvents
        .map((e) => `#${e.sequence} [${e.actionType}] ${e.summary}`)
        .join(' | ');
      const driftKeys = Array.from(new Set(scopedDrifts.map((d) => d.issueKey))).join(', ');

      return {
        campaignId: asString(campaignId),
        chainValid: Boolean(verification.valid),
        checkedEventCount: asNumber(verification.checkedEventCount),
        headEventHash: asString(verification.headEventHash),
        activeDriftAlarmCount: scopedDrifts.length,
        driftIssueKeys: driftKeys,
        failureSummary: asString(failureSummary),
        recentEventSummary: asString(recentEventSummary),
        summary: verification.valid
          ? `SHA-256 ledger verified (${verification.checkedEventCount} events, head ${verification.headEventHash.slice(0, 12)}). Active drift alarms: ${scopedDrifts.length}.`
          : `ALERT: Audit ledger integrity check failed (${verification.failures.length} failure(s)).`,
        snapshotRevision: asNumber(loaded.snapshot.revision),
      };
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      return opaqueDenied;
    }
  };

  // 8. stage-clearance-remediation (CREATE) — hard confirmStage: true zero-write guard
  const stageClearanceRemediationAction = async (raw?: unknown) => {
    const refused = (reason: string, snapshotRevision = 0) => ({
      staged: false,
      draftId: '',
      status: 'REJECTED',
      executable: false,
      verificationMode: 'REFUSED',
      totalSwapCostUsd: 0,
      mediaProtectedUsd: 0,
      reason,
      snapshotRevision,
    });

    try {
      const inputs = extractInputs(raw);

      // Zero-write gate BEFORE touching KVS!
      if (inputs.confirmStage !== true) {
        await service.jira.getCurrentUser();
        return refused(
          'Confirmation required: confirmStage must be explicitly true to stage a remediation draft. Zero changes were written.',
        );
      }

      const rawType = asString(inputs.remediationType).trim().toUpperCase() as RemediationType;
      if (!VALID_REMEDIATION_TYPES.has(rawType)) {
        return refused(
          `Invalid remediationType "${rawType}". Must be ASSET_SWAP, TERRITORY_CARVE_OUT, RELEASE_VERIFICATION, or DATE_ADJUSTMENT.`,
        );
      }

      const rationale = asOptionalString(inputs.rationale);
      if (!rationale) {
        return refused('rationale is required to stage a remediation draft.');
      }

      await service.jira.getCurrentUser();
      const issueKey = asOptionalString(inputs.issueKey);
      if (issueKey) {
        const status = await service.jira.getSingleIssueLiveStatus(issueKey);
        if (!status.accessible) {
          return refused('Issue not found or access denied.');
        }
      }

      const campaignId = await service.resolveDefaultCampaignId(
        asOptionalString(inputs.campaignId),
        issueKey,
      );
      if (!campaignId) {
        return refused('No active RightsWindow campaign found.');
      }

      const fromAssetId = asOptionalString(inputs.fromAssetId);
      const toAssetId = asOptionalString(inputs.toAssetId);
      let explicitSwaps: AssetSwapSpec[] | undefined;
      if (fromAssetId && toAssetId) {
        explicitSwaps = [
          {
            fromAssetId,
            fromAssetCode: fromAssetId,
            fromAssetName: fromAssetId,
            toAssetId,
            toAssetCode: toAssetId,
            toAssetName: toAssetId,
            swapCostUsd: 0,
            affectedDeliverableIds: [],
            restoredLaunchIds: [],
          },
        ];
      }

      const draft = await service.stageRemediationDraft({
        campaignId,
        remediationType: rawType,
        rationale,
        swaps: explicitSwaps,
        issueKey,
      });

      const staged = draft.status === 'PENDING';
      return {
        staged,
        draftId: staged ? asString(draft.draftId) : '',
        status: asString(draft.status),
        executable: Boolean(draft.executable),
        verificationMode: asString(draft.verificationMode),
        totalSwapCostUsd: asNumber(draft.totalSwapCostUsd),
        mediaProtectedUsd: asNumber(draft.mediaProtectedUsd),
        reason: staged
          ? `Staged ${draft.remediationType} draft ${draft.draftId} (${draft.verificationMode}) for human approval in RightsWindow Studio.`
          : 'Refused: proposed swap failed server 4D clearance or release verification.',
        snapshotRevision: asNumber(draft.pinnedSnapshotRevision),
      };
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      return refused(err instanceof Error ? err.message : 'Unable to stage remediation draft.');
    }
  };

  const executeToolByKey: McpToolExecutor = async (
    toolKey: McpToolKey,
    inputs: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    switch (toolKey) {
      case 'list-campaigns':
        return listCampaignsAction(inputs);
      case 'evaluate-launch-clearance':
        return evaluateLaunchClearanceAction(inputs);
      case 'simulate-date-slip':
        return simulateDateSlipAction(inputs);
      case 'compute-min-cost-swap':
        return computeMinCostSwapAction(inputs);
      case 'audit-rights-rider':
        return auditRightsRiderAction(inputs);
      case 'inspect-asset-blast-radius':
        return inspectAssetBlastRadiusAction(inputs);
      case 'inspect-audit-forensics':
        return inspectAuditForensicsAction(inputs);
      case 'stage-clearance-remediation':
        return stageClearanceRemediationAction(inputs);
      default: {
        const exhaustive: never = toolKey;
        throw new Error(`Unsupported MCP toolKey: ${String(exhaustive)}`);
      }
    }
  };

  return {
    listCampaignsAction,
    evaluateLaunchClearanceAction,
    simulateDateSlipAction,
    computeMinCostSwapAction,
    auditRightsRiderAction,
    inspectAssetBlastRadiusAction,
    inspectAuditForensicsAction,
    stageClearanceRemediationAction,
    executeToolByKey,
  };
}
