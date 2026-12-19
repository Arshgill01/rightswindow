import type {
  AssetSwapSpec,
  AssetUsageRecord,
  AuditActionType,
  AuditEventDelta,
  AuditEventRecord,
  AtomicRightsAsset,
  CampaignClearanceSummary,
  CampaignLaunch,
  CampaignSnapshot,
  CarveOutPlanResult,
  Channel,
  ClearanceCertificate,
  ClearanceState,
  CompetitorCategory,
  CompositeDeliverable,
  DriftAlertSummary,
  ExclusivityRestriction,
  Id,
  IsoDate,
  LaunchClearanceEvaluation,
  LaunchSlipDelta,
  LedgerVerificationResult,
  MatrixCellStatus,
  MinCostSwapPlan,
  PresetId,
  RevocationSimulationResult,
  RightsGrant,
  RightsRiderAmendment,
  RightsRiderAuditResult,
  RightsRiderClauseFinding,
  RightsViolation,
  SlipSimulationResult,
  StagedRemediationDraft,
  SwapPlanResult,
  Territory,
  TerritoryCarveOutSlice,
  TripwireAssetHit,
} from '../../../src/domain/rightswindow/types';
import type {
  AuditLedgerResponse,
  BootstrapResponse,
  CampaignSummary,
  CampaignViewPayload,
  CompatibleProjectsResponse,
  JiraIssueLiveStatus,
  McpToolKey,
  McpToolTestResult,
  ReplayFramePayload,
  ResolverMethodMap,
  ResolverMethodName,
  SeedPresetCampaignResponse,
} from '../../../src/handlers/resolverContract';
import { computeCanonicalAuditHash, sha256HexBrowser } from './utils/cryptoVerify';
import { addDaysIso, daysBetweenIso, formatUsd } from './utils/formatters';
import {
  buildDefaultRiderAmendments as buildDefaultHeroRiderAmendments,
  DEFAULT_AGENCY_RIDER_EMAIL as HERO_AGENCY_RIDER_EMAIL,
} from './utils/riderDefaults';

const APP_ARI = 'ari:cloud:ecosystem::app/d5449982-8f49-4701-801b-8834c0311467';
const MCP_ENDPOINT_URL = 'https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467';

const CURRENT_USER = {
  accountId: '712020:rw-clearance-lead',
  displayName: 'Maya Chen (Global Marketing & Rights Ops)',
};

// ---------------------------------------------------------------------------
// 4D Territory, Channel, Date Interval & Exclusivity Deterministic Solvers
// ---------------------------------------------------------------------------

function territoryCovers(granted: Territory, required: Territory): boolean {
  if (granted === 'GLOBAL') return true;
  if (granted === required) return true;
  if (granted === 'EU' && required === 'DACH') return true;
  return false;
}

function grantCoversTerritory(grant: RightsGrant, required: Territory): boolean {
  const excluded = grant.excludedTerritories ?? [];
  for (const ex of excluded) {
    if (territoryCovers(ex, required)) {
      return false;
    }
  }
  return grant.territories.some((g) => territoryCovers(g, required));
}

function grantCoversChannel(grant: RightsGrant, required: Channel): boolean {
  if ((grant.excludedChannels ?? []).includes(required)) return false;
  return grant.channels.includes(required);
}

function intervalsOverlap(aStart: IsoDate, aEnd: IsoDate, bStart: IsoDate, bEnd: IsoDate): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

interface MergedInterval {
  startIso: IsoDate;
  endIso: IsoDate;
}

function mergeGrantIntervals(grants: RightsGrant[]): MergedInterval[] {
  if (grants.length === 0) return [];
  const sorted = [...grants]
    .filter((g) => g.validFromIso <= g.validUntilIso)
    .sort((a, b) => a.validFromIso.localeCompare(b.validFromIso));
  if (sorted.length === 0) return [];

  const merged: MergedInterval[] = [
    { startIso: sorted[0].validFromIso, endIso: sorted[0].validUntilIso },
  ];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = merged[merged.length - 1];
    const next = sorted[i];
    if (next.validFromIso <= addDaysIso(cur.endIso, 1)) {
      if (next.validUntilIso > cur.endIso) {
        cur.endIso = next.validUntilIso;
      }
    } else {
      merged.push({ startIso: next.validFromIso, endIso: next.validUntilIso });
    }
  }
  return merged;
}

function collectDeliverableChain(
  snapshot: CampaignSnapshot,
  deliverableIds: Id[],
): {
  deliverables: CompositeDeliverable[];
  assetLinks: Array<{ deliverableChain: Id[]; deliverable: CompositeDeliverable; asset: AtomicRightsAsset }>;
} {
  const delivMap = new Map(snapshot.deliverables.map((d) => [d.id, d]));
  const assetMap = new Map(snapshot.assets.map((a) => [a.id, a]));
  const visitedDelivs = new Set<Id>();
  const orderedDelivs: CompositeDeliverable[] = [];
  const assetLinks: Array<{
    deliverableChain: Id[];
    deliverable: CompositeDeliverable;
    asset: AtomicRightsAsset;
  }> = [];

  function dfs(delivId: Id, chain: Id[]) {
    if (chain.includes(delivId)) return;
    const deliv = delivMap.get(delivId);
    if (!deliv) return;
    const nextChain = [...chain, delivId];
    if (!visitedDelivs.has(delivId)) {
      visitedDelivs.add(delivId);
      orderedDelivs.push(deliv);
    }
    for (const assetId of deliv.assetIds) {
      const asset = assetMap.get(assetId);
      if (asset) {
        assetLinks.push({ deliverableChain: nextChain, deliverable: deliv, asset });
      }
    }
    for (const childId of deliv.childDeliverableIds ?? []) {
      dfs(childId, nextChain);
    }
  }

  for (const id of deliverableIds) {
    dfs(id, []);
  }
  return { deliverables: orderedDelivs, assetLinks };
}

function resolveSliceBudget(launch: CampaignLaunch, territory: Territory, channel: Channel): number {
  const explicit = launch.sliceBudgets?.find(
    (s) => s.territory === territory && s.channel === channel,
  );
  if (explicit) return explicit.mediaBudgetUsd;
  const totalCells = Math.max(1, launch.territories.length * launch.channels.length);
  return Math.round(launch.mediaBudgetUsd / totalCells);
}

async function evaluateLaunch4D(
  snapshot: CampaignSnapshot,
  launch: CampaignLaunch,
  evaluatedAtIso: string,
): Promise<LaunchClearanceEvaluation> {
  const { deliverables, assetLinks } = collectDeliverableChain(snapshot, launch.deliverableIds);
  const referencedDeliverableIds = deliverables.map((d) => d.id);
  const referencedAssetIds = Array.from(new Set(assetLinks.map((l) => l.asset.id)));

  const activeCategories = new Set<CompetitorCategory>([
    ...snapshot.brandCategories,
    ...launch.competitorCategories,
  ]);

  const violations: RightsViolation[] = [];
  const warnings: RightsViolation[] = [];
  const matrixCells: MatrixCellStatus[] = [];

  for (const territory of launch.territories) {
    for (const channel of launch.channels) {
      const sliceBudget = resolveSliceBudget(launch, territory, channel);
      const cellBlockingAssets = new Set<Id>();
      const cellStates: ClearanceState[] = [];
      let cellEarliestExpiry: IsoDate | null = null;
      let cellViolationCount = 0;

      for (const link of assetLinks) {
        const { asset, deliverable, deliverableChain } = link;
        const formattedPath = `${launch.jiraIssueKey || launch.launchCode} → ${deliverableChain.join(' → ')} → ${asset.code}`;

        // 1. Fail-closed release check
        if (asset.releaseStatus !== 'SIGNED_VERIFIED') {
          const isRevoked = asset.releaseStatus === 'REVOKED';
          const vKind = isRevoked ? 'LICENSE_REVOKED' : 'UNKNOWN_MISSING_RELEASE';
          const cState: ClearanceState = isRevoked ? 'LICENSE_REVOKED' : 'UNKNOWN_MISSING_RELEASE';
          cellBlockingAssets.add(asset.id);
          cellStates.push(cState);
          cellViolationCount += 1;
          violations.push({
            id: `v-${launch.id}-${asset.id}-${territory}-${channel}-rel`,
            kind: vKind,
            severity: 'BLOCKING',
            launchId: launch.id,
            deliverableId: deliverable.id,
            assetId: asset.id,
            territory,
            channel,
            requiredStartIso: launch.windowStartIso,
            requiredEndIso: launch.windowEndIso,
            reason: isRevoked
              ? `${asset.code} (${asset.name}) license has been revoked by ${asset.licensor}.`
              : `${asset.code} (${asset.name}) has no signed release attestation (${asset.releaseStatus}) — fail-closed block.`,
            witness: {
              launchId: launch.id,
              launchCode: launch.launchCode,
              deliverableChain,
              assetId: asset.id,
              assetCode: asset.code,
              assetName: asset.name,
              formattedPath,
            },
          });
          continue;
        }

        // 2. Territory & Channel coverage
        const territoryGrants = asset.grants.filter((g) => grantCoversTerritory(g, territory));
        if (territoryGrants.length === 0) {
          cellBlockingAssets.add(asset.id);
          cellStates.push('BLOCKED_TERRITORY');
          cellViolationCount += 1;
          violations.push({
            id: `v-${launch.id}-${asset.id}-${territory}-${channel}-terr`,
            kind: 'TERRITORY_UNCOVERED',
            severity: 'BLOCKING',
            launchId: launch.id,
            deliverableId: deliverable.id,
            assetId: asset.id,
            territory,
            channel,
            requiredStartIso: launch.windowStartIso,
            requiredEndIso: launch.windowEndIso,
            reason: `${asset.code} (${asset.name}) has no valid rights grant covering territory ${territory}.`,
            witness: {
              launchId: launch.id,
              launchCode: launch.launchCode,
              deliverableChain,
              assetId: asset.id,
              assetCode: asset.code,
              assetName: asset.name,
              formattedPath,
            },
          });
          continue;
        }

        const tcGrants = territoryGrants.filter((g) => grantCoversChannel(g, channel));
        if (tcGrants.length === 0) {
          cellBlockingAssets.add(asset.id);
          cellStates.push('BLOCKED_CHANNEL');
          cellViolationCount += 1;
          violations.push({
            id: `v-${launch.id}-${asset.id}-${territory}-${channel}-chan`,
            kind: 'CHANNEL_UNCOVERED',
            severity: 'BLOCKING',
            launchId: launch.id,
            deliverableId: deliverable.id,
            assetId: asset.id,
            territory,
            channel,
            requiredStartIso: launch.windowStartIso,
            requiredEndIso: launch.windowEndIso,
            reason: `${asset.code} (${asset.name}) is not licensed for ${channel} in ${territory}.`,
            witness: {
              launchId: launch.id,
              launchCode: launch.launchCode,
              deliverableChain,
              assetId: asset.id,
              assetCode: asset.code,
              assetName: asset.name,
              formattedPath,
            },
          });
          continue;
        }

        // 3. Date interval union coverage
        const merged = mergeGrantIntervals(tcGrants);
        const covering = merged.find(
          (iv) => iv.startIso <= launch.windowStartIso && iv.endIso >= launch.windowEndIso,
        );

        if (!covering) {
          const latestEnd = merged.reduce(
            (acc, iv) => (iv.endIso > acc ? iv.endIso : acc),
            merged[0]?.endIso ?? launch.windowStartIso,
          );
          const earliestStart = merged[0]?.startIso ?? launch.windowStartIso;
          const notYetActive = earliestStart > launch.windowStartIso && latestEnd >= launch.windowEndIso;
          const uncoveredDays = notYetActive
            ? daysBetweenIso(launch.windowStartIso, earliestStart)
            : Math.max(1, daysBetweenIso(latestEnd, launch.windowEndIso));

          cellBlockingAssets.add(asset.id);
          cellStates.push('BLOCKED_EXPIRED');
          cellViolationCount += 1;
          if (!cellEarliestExpiry || latestEnd < cellEarliestExpiry) {
            cellEarliestExpiry = latestEnd;
          }
          violations.push({
            id: `v-${launch.id}-${asset.id}-${territory}-${channel}-exp`,
            kind: notYetActive ? 'WINDOW_NOT_YET_ACTIVE' : 'WINDOW_EXPIRED',
            severity: 'BLOCKING',
            launchId: launch.id,
            deliverableId: deliverable.id,
            assetId: asset.id,
            territory,
            channel,
            requiredStartIso: launch.windowStartIso,
            requiredEndIso: launch.windowEndIso,
            grantValidFromIso: earliestStart,
            grantValidUntilIso: latestEnd,
            uncoveredDays,
            reason: notYetActive
              ? `${asset.code} (${asset.name}) grant begins ${earliestStart}, after launch start ${launch.windowStartIso}.`
              : `${asset.code} (${asset.name}) ${territory} ${channel} license expires ${latestEnd}, ${uncoveredDays}d before launch end ${launch.windowEndIso}.`,
            witness: {
              launchId: launch.id,
              launchCode: launch.launchCode,
              deliverableChain,
              assetId: asset.id,
              assetCode: asset.code,
              assetName: asset.name,
              grantId: tcGrants[0]?.id,
              formattedPath,
            },
          });
        } else {
          if (!cellEarliestExpiry || covering.endIso < cellEarliestExpiry) {
            cellEarliestExpiry = covering.endIso;
          }
        }

        // 4. Competitor Exclusivity intersection
        for (const excl of asset.exclusivityRestrictions) {
          if (!activeCategories.has(excl.category)) continue;
          const terrOverlap = excl.territories.some(
            (et) => territoryCovers(et, territory) || territoryCovers(territory, et),
          );
          if (!terrOverlap) continue;
          if (!excl.channels.includes(channel)) continue;
          if (!intervalsOverlap(excl.validFromIso, excl.validUntilIso, launch.windowStartIso, launch.windowEndIso)) {
            continue;
          }
          cellBlockingAssets.add(asset.id);
          cellStates.push('BLOCKED_EXCLUSIVITY');
          cellViolationCount += 1;
          violations.push({
            id: `v-${launch.id}-${asset.id}-${territory}-${channel}-excl-${excl.id}`,
            kind: 'EXCLUSIVITY_CLASH',
            severity: 'BLOCKING',
            launchId: launch.id,
            deliverableId: deliverable.id,
            assetId: asset.id,
            territory,
            channel,
            requiredStartIso: launch.windowStartIso,
            requiredEndIso: launch.windowEndIso,
            competitorName: excl.competitorName,
            competitorCategory: excl.category,
            reason: `${asset.code} carries ${excl.category} competitor exclusivity (${excl.competitorName}, ${excl.clauseReference}) across ${territory} ${channel}.`,
            witness: {
              launchId: launch.id,
              launchCode: launch.launchCode,
              deliverableChain,
              assetId: asset.id,
              assetCode: asset.code,
              assetName: asset.name,
              exclusivityId: excl.id,
              formattedPath,
            },
          });
        }
      }

      const headroomDays = cellEarliestExpiry
        ? daysBetweenIso(launch.windowEndIso, cellEarliestExpiry)
        : null;

      let cellState: ClearanceState = 'CLEARED';
      if (cellStates.length > 0) {
        const priority: ClearanceState[] = [
          'LICENSE_REVOKED',
          'UNKNOWN_MISSING_RELEASE',
          'BLOCKED_EXPIRED',
          'BLOCKED_EXCLUSIVITY',
          'BLOCKED_TERRITORY',
          'BLOCKED_CHANNEL',
        ];
        cellState = priority.find((p) => cellStates.includes(p)) ?? cellStates[0];
      } else if (headroomDays !== null && headroomDays <= 5) {
        cellState = 'EXPIRING_SOON';
      }

      matrixCells.push({
        territory,
        channel,
        state: cellState,
        isCleared: cellStates.length === 0,
        earliestExpiryIso: cellEarliestExpiry,
        headroomDays,
        blockingAssetIds: Array.from(cellBlockingAssets),
        violationCount: cellViolationCount,
        mediaBudgetUsd: sliceBudget,
      });
    }
  }

  // Deduplicate identical violations across multiple deliverables referencing same asset
  const uniqueViolationsMap = new Map<string, RightsViolation>();
  for (const v of violations) {
    if (!uniqueViolationsMap.has(v.id)) {
      uniqueViolationsMap.set(v.id, v);
    }
  }
  const dedupedViolations = Array.from(uniqueViolationsMap.values());

  const isCleared = dedupedViolations.length === 0;
  const blockedAssetIds = Array.from(new Set(dedupedViolations.map((v) => v.assetId)));
  const hasExclusivityClash = dedupedViolations.some((v) => v.kind === 'EXCLUSIVITY_CLASH');

  const expiries = matrixCells
    .map((c) => c.earliestExpiryIso)
    .filter((e): e is IsoDate => Boolean(e))
    .sort();
  const earliestExpiryIso = expiries[0] ?? null;
  const earliestExpiryMs = earliestExpiryIso
    ? Date.parse(`${earliestExpiryIso}T23:59:59.999Z`)
    : null;
  const headroomDays = earliestExpiryIso
    ? daysBetweenIso(launch.windowEndIso, earliestExpiryIso)
    : null;

  let clearanceState: ClearanceState = 'CLEARED';
  if (!isCleared) {
    const priority: ClearanceState[] = [
      'LICENSE_REVOKED',
      'UNKNOWN_MISSING_RELEASE',
      'BLOCKED_EXPIRED',
      'BLOCKED_EXCLUSIVITY',
      'BLOCKED_TERRITORY',
      'BLOCKED_CHANNEL',
    ];
    const cellStates = matrixCells.map((c) => c.state);
    clearanceState = priority.find((p) => cellStates.includes(p)) ?? 'BLOCKED_EXPIRED';
  } else if (matrixCells.some((c) => c.state === 'EXPIRING_SOON')) {
    clearanceState = 'EXPIRING_SOON';
  }

  const canonicalObj = {
    campaignId: snapshot.campaignId,
    checkedAssetIds: [...referencedAssetIds].sort(),
    clearanceState,
    decision: isCleared ? 'CLEARED' : 'BLOCKED',
    earliestExpiryIso,
    earliestExpiryMs,
    jiraIssueKey: launch.jiraIssueKey ?? null,
    launchCode: launch.launchCode,
    launchId: launch.id,
    snapshotRevision: snapshot.revision,
    version: 'rw-cert-v1',
    violationCount: dedupedViolations.length,
  };
  const canonicalPayload = JSON.stringify(canonicalObj);
  const digestSha256 = await sha256HexBrowser(canonicalPayload);

  const certificate: ClearanceCertificate = {
    version: 'rw-cert-v1',
    campaignId: snapshot.campaignId,
    launchId: launch.id,
    launchCode: launch.launchCode,
    jiraIssueKey: launch.jiraIssueKey,
    snapshotRevision: snapshot.revision,
    evaluatedAtIso,
    decision: isCleared ? 'CLEARED' : 'BLOCKED',
    clearanceState,
    checkedAssetIds: [...referencedAssetIds].sort(),
    violationCount: dedupedViolations.length,
    earliestExpiryIso,
    earliestExpiryMs,
    canonicalPayload,
    digestSha256,
  };

  const mediaAtRiskUsd = isCleared ? 0 : launch.mediaBudgetUsd;

  return {
    launchId: launch.id,
    launchCode: launch.launchCode,
    jiraIssueKey: launch.jiraIssueKey,
    clearanceState,
    isCleared,
    headroomDays,
    earliestExpiryIso,
    earliestExpiryMs,
    mediaBudgetUsd: launch.mediaBudgetUsd,
    mediaAtRiskUsd,
    referencedDeliverableIds,
    referencedAssetIds,
    blockedAssetIds,
    hasExclusivityClash,
    violations: dedupedViolations,
    warnings,
    matrixCells,
    certificate,
    workflowGate: {
      launchAllowed: isCleared,
      clearanceState,
      reason: isCleared
        ? 'All 4D rights, talent releases, and exclusivity proofs verified.'
        : dedupedViolations[0]?.reason ?? 'Unresolved 4D rights block.',
      earliestExpiryIso,
      earliestExpiryMs,
      blockedAssetCount: blockedAssetIds.length,
      mediaAtRiskUsd,
      hasExclusivityClash,
      certificateHash: digestSha256,
      snapshotRevision: snapshot.revision,
      projectedAtIso: evaluatedAtIso,
    },
  };
}

export async function evaluateCampaign4D(
  snapshot: CampaignSnapshot,
): Promise<CampaignClearanceSummary> {
  const evaluatedAtIso = snapshot.updatedAtIso || '2026-01-05T10:00:00.000Z';
  const launchEvaluations: Record<Id, LaunchClearanceEvaluation> = {};
  const assetUsageIndex: Record<Id, AssetUsageRecord> = {};

  for (const asset of snapshot.assets) {
    assetUsageIndex[asset.id] = {
      assetId: asset.id,
      deliverableIds: snapshot.deliverables
        .filter((d) => d.assetIds.includes(asset.id))
        .map((d) => d.id),
      launchIds: [],
      blockedLaunchIds: [],
      totalMediaUsd: 0,
      mediaAtRiskUsd: 0,
    };
  }

  let clearedLaunchCount = 0;
  let blockedLaunchCount = 0;
  let expiringSoonLaunchCount = 0;
  let totalMediaBudgetUsd = 0;
  let protectedMediaUsd = 0;
  let mediaAtRiskUsd = 0;
  let hasAnyExclusivityClash = false;

  for (const launch of snapshot.launches) {
    const ev = await evaluateLaunch4D(snapshot, launch, evaluatedAtIso);
    launchEvaluations[launch.id] = ev;
    totalMediaBudgetUsd += launch.mediaBudgetUsd;

    if (ev.isCleared) {
      clearedLaunchCount += 1;
      protectedMediaUsd += launch.mediaBudgetUsd;
      if (ev.clearanceState === 'EXPIRING_SOON') {
        expiringSoonLaunchCount += 1;
      }
    } else {
      blockedLaunchCount += 1;
      mediaAtRiskUsd += launch.mediaBudgetUsd;
    }
    if (ev.hasExclusivityClash) {
      hasAnyExclusivityClash = true;
    }

    for (const assetId of ev.referencedAssetIds) {
      const rec = assetUsageIndex[assetId];
      if (rec) {
        rec.launchIds.push(launch.id);
        rec.totalMediaUsd += launch.mediaBudgetUsd;
        if (ev.blockedAssetIds.includes(assetId)) {
          rec.blockedLaunchIds.push(launch.id);
          rec.mediaAtRiskUsd += launch.mediaBudgetUsd;
        }
      }
    }
  }

  return {
    campaignId: snapshot.campaignId,
    snapshotRevision: snapshot.revision,
    evaluatedAtIso,
    totalLaunchCount: snapshot.launches.length,
    clearedLaunchCount,
    blockedLaunchCount,
    expiringSoonLaunchCount,
    totalMediaBudgetUsd,
    protectedMediaUsd,
    mediaAtRiskUsd,
    hasAnyExclusivityClash,
    launchEvaluations,
    assetUsageIndex,
  };
}

// ---------------------------------------------------------------------------
// Solver 2 & Solver 3: Slip Simulation + Exact Branch-and-Bound Min-Cost Swap
// ---------------------------------------------------------------------------

function cloneSnapshot(snapshot: CampaignSnapshot): CampaignSnapshot {
  return JSON.parse(JSON.stringify(snapshot)) as CampaignSnapshot;
}

function findLaunchByKeyOrId(snapshot: CampaignSnapshot, keyOrId: string): CampaignLaunch | undefined {
  return snapshot.launches.find(
    (l) =>
      l.id === keyOrId ||
      l.launchCode.toLowerCase() === keyOrId.toLowerCase() ||
      l.jiraIssueKey?.toLowerCase() === keyOrId.toLowerCase(),
  );
}

function getDownstreamDependents(snapshot: CampaignSnapshot, anchorId: Id): Set<Id> {
  const affected = new Set<Id>([anchorId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const launch of snapshot.launches) {
      if (!affected.has(launch.id) && launch.dependsOnLaunchIds.some((dep) => affected.has(dep))) {
        affected.add(launch.id);
        changed = true;
      }
    }
  }
  return affected;
}

function applyDateSlipToClone(
  snapshot: CampaignSnapshot,
  anchorLaunchId: Id,
  slipDays: number,
  cascadeDependents: boolean,
): { slipped: CampaignSnapshot; affectedIds: Id[] } {
  const slipped = cloneSnapshot(snapshot);
  const affectedSet = cascadeDependents
    ? getDownstreamDependents(slipped, anchorLaunchId)
    : new Set<Id>([anchorLaunchId]);

  for (const launch of slipped.launches) {
    if (affectedSet.has(launch.id)) {
      launch.windowStartIso = addDaysIso(launch.windowStartIso, slipDays);
      launch.windowEndIso = addDaysIso(launch.windowEndIso, slipDays);
    }
  }
  return { slipped, affectedIds: Array.from(affectedSet) };
}

async function runMinCostOptimizer(
  snapshot: CampaignSnapshot,
  targetLaunchIds?: Id[],
  maxBudgetUsd?: number,
): Promise<MinCostSwapPlan> {
  const baseEval = await evaluateCampaign4D(snapshot);
  const scopeIds =
    targetLaunchIds && targetLaunchIds.length > 0
      ? targetLaunchIds
      : snapshot.launches.map((l) => l.id);

  const initialBlockedLaunchIds = scopeIds.filter(
    (id) => baseEval.launchEvaluations[id] && !baseEval.launchEvaluations[id].isCleared,
  );
  const initialMediaAtRiskUsd = initialBlockedLaunchIds.reduce(
    (sum, id) => sum + (baseEval.launchEvaluations[id]?.mediaBudgetUsd ?? 0),
    0,
  );

  if (initialBlockedLaunchIds.length === 0) {
    const emptySwap: SwapPlanResult = {
      status: 'NO_ACTION_NEEDED',
      optimalityProven: true,
      exploredStates: 1,
      swaps: [],
      totalSwapCostUsd: 0,
      restoredLaunchIds: [],
      remainingBlockedLaunchIds: [],
      mediaProtectedUsd: 0,
      netSavingsUsd: 0,
      roiMultiple: null,
      summary: 'All targeted launches are already cleared.',
    };
    const emptyCarve: CarveOutPlanResult = {
      status: 'NO_ACTION_NEEDED',
      slices: [],
      totalMediaLossUsd: 0,
      preservedMediaUsd: scopeIds.reduce(
        (sum, id) => sum + (baseEval.launchEvaluations[id]?.mediaBudgetUsd ?? 0),
        0,
      ),
      summary: 'Zero territory or channel carve-outs required.',
    };
    return {
      campaignId: snapshot.campaignId,
      snapshotRevision: snapshot.revision,
      targetLaunchIds: scopeIds,
      initialBlockedLaunchIds: [],
      initialMediaAtRiskUsd: 0,
      bestSwapPlan: emptySwap,
      bestCarveOutPlan: emptyCarve,
      recommendedStrategy: 'NO_ACTION_NEEDED',
      comparisonSummary: 'All targeted regional launches pass 4D clearance.',
    };
  }

  // Collect blocking asset IDs across target blocked launches
  const blockingAssetIds = Array.from(
    new Set(
      initialBlockedLaunchIds.flatMap(
        (id) => baseEval.launchEvaluations[id]?.blockedAssetIds ?? [],
      ),
    ),
  ).sort();

  const assetMap = new Map(snapshot.assets.map((a) => [a.id, a]));
  const candidatesByBlocking = new Map<Id, AtomicRightsAsset[]>();

  for (const bId of blockingAssetIds) {
    const blockingAsset = assetMap.get(bId);
    if (!blockingAsset) continue;
    const candidates = snapshot.assets
      .filter(
        (cand) =>
          cand.id !== bId &&
          cand.releaseStatus === 'SIGNED_VERIFIED' &&
          cand.kind === blockingAsset.kind &&
          (cand.roleTag === blockingAsset.roleTag ||
            (cand.replacesAssetIds ?? []).includes(bId)),
      )
      .sort(
        (a, b) =>
          a.replacementCostUsd - b.replacementCostUsd || a.id.localeCompare(b.id),
      );
    candidatesByBlocking.set(bId, candidates);
  }

  // Exact Branch-and-Bound search over blocking assets
  let exploredStates = 0;
  let bestChoice: Map<Id, AtomicRightsAsset> | null = null;
  let bestRestoredCount = -1;
  let bestMediaProtected = -1;
  let bestCost = Number.POSITIVE_INFINITY;

  async function dfs(idx: number, currentMap: Map<Id, AtomicRightsAsset>, runningCost: number) {
    if (maxBudgetUsd !== undefined && runningCost > maxBudgetUsd) return;
    if (idx === blockingAssetIds.length) {
      exploredStates += 1;
      const testSnap = cloneSnapshot(snapshot);
      for (const deliv of testSnap.deliverables) {
        deliv.assetIds = deliv.assetIds.map((aid) => currentMap.get(aid)?.id ?? aid);
      }
      const testEval = await evaluateCampaign4D(testSnap);
      const restored = initialBlockedLaunchIds.filter(
        (lid) => testEval.launchEvaluations[lid]?.isCleared,
      );
      const protectedUsd = restored.reduce(
        (s, lid) => s + (testEval.launchEvaluations[lid]?.mediaBudgetUsd ?? 0),
        0,
      );

      const isBetter =
        restored.length > bestRestoredCount ||
        (restored.length === bestRestoredCount && protectedUsd > bestMediaProtected) ||
        (restored.length === bestRestoredCount &&
          protectedUsd === bestMediaProtected &&
          runningCost < bestCost) ||
        (restored.length === bestRestoredCount &&
          protectedUsd === bestMediaProtected &&
          runningCost === bestCost &&
          bestChoice !== null &&
          currentMap.size < bestChoice.size);

      if (restored.length > 0 && isBetter) {
        bestRestoredCount = restored.length;
        bestMediaProtected = protectedUsd;
        bestCost = runningCost;
        bestChoice = new Map(currentMap);
      }
      return;
    }

    const bId = blockingAssetIds[idx];
    const cands = candidatesByBlocking.get(bId) ?? [];
    for (const cand of cands) {
      currentMap.set(bId, cand);
      await dfs(idx + 1, currentMap, runningCost + cand.replacementCostUsd);
      currentMap.delete(bId);
    }
    // Also explore leaving bId unswapped (e.g. if it needs release verification while another asset swaps)
    await dfs(idx + 1, currentMap, runningCost);
  }

  await dfs(0, new Map(), 0);

  // Build SwapPlanResult
  let bestSwapPlan: SwapPlanResult;
  if (bestChoice && bestRestoredCount > 0) {
    const chosenMap: Map<Id, AtomicRightsAsset> = bestChoice;
    const testSnap = cloneSnapshot(snapshot);
    for (const deliv of testSnap.deliverables) {
      deliv.assetIds = deliv.assetIds.map((aid) => chosenMap.get(aid)?.id ?? aid);
    }
    const postEval = await evaluateCampaign4D(testSnap);
    const restoredLaunchIds = initialBlockedLaunchIds.filter(
      (lid) => postEval.launchEvaluations[lid]?.isCleared,
    );
    const remainingBlockedLaunchIds = initialBlockedLaunchIds.filter(
      (lid) => !postEval.launchEvaluations[lid]?.isCleared,
    );

    const swaps: AssetSwapSpec[] = Array.from(chosenMap.entries()).map(([fromId, toAsset]) => {
      const fromAsset = assetMap.get(fromId)!;
      const affectedDeliverableIds = snapshot.deliverables
        .filter((d) => d.assetIds.includes(fromId))
        .map((d) => d.id);
      return {
        fromAssetId: fromId,
        fromAssetCode: fromAsset.code,
        fromAssetName: fromAsset.name,
        toAssetId: toAsset.id,
        toAssetCode: toAsset.code,
        toAssetName: toAsset.name,
        swapCostUsd: toAsset.replacementCostUsd,
        affectedDeliverableIds,
        restoredLaunchIds,
      };
    });

    const totalSwapCostUsd = swaps.reduce((s, sw) => s + sw.swapCostUsd, 0);
    const mediaProtectedUsd = restoredLaunchIds.reduce(
      (s, lid) => s + (postEval.launchEvaluations[lid]?.mediaBudgetUsd ?? 0),
      0,
    );
    const netSavingsUsd = mediaProtectedUsd - totalSwapCostUsd;
    const roiMultiple =
      totalSwapCostUsd > 0 ? Math.round(mediaProtectedUsd / totalSwapCostUsd) : null;

    const swapDesc = swaps
      .map((sw) => `${sw.fromAssetCode} → ${sw.toAssetCode} (${formatUsd(sw.swapCostUsd)})`)
      .join(', ');

    bestSwapPlan = {
      status: 'OPTIMAL',
      optimalityProven: true,
      exploredStates,
      swaps,
      totalSwapCostUsd,
      restoredLaunchIds,
      remainingBlockedLaunchIds,
      mediaProtectedUsd,
      netSavingsUsd,
      roiMultiple,
      summary: `${swapDesc} restores ${restoredLaunchIds.length} launch${restoredLaunchIds.length === 1 ? '' : 'es'} and protects ${formatUsd(mediaProtectedUsd)} media spend${roiMultiple ? ` (${roiMultiple.toLocaleString('en-US')}x ROI)` : ''}.`,
    };
  } else {
    bestSwapPlan = {
      status: 'INFEASIBLE',
      optimalityProven: true,
      exploredStates,
      swaps: [],
      totalSwapCostUsd: 0,
      restoredLaunchIds: [],
      remainingBlockedLaunchIds: initialBlockedLaunchIds,
      mediaProtectedUsd: 0,
      netSavingsUsd: 0,
      roiMultiple: null,
      summary:
        'No pre-cleared backup asset alone unblocks all violations; signed talent release attestation or territory carve-out required.',
    };
  }

  // Phase B: Territory/Channel Carve-Out Plan
  const carveSlices: TerritoryCarveOutSlice[] = [];
  for (const lid of initialBlockedLaunchIds) {
    const launch = snapshot.launches.find((l) => l.id === lid);
    const ev = baseEval.launchEvaluations[lid];
    if (!launch || !ev) continue;
    for (const cell of ev.matrixCells) {
      if (!cell.isCleared) {
        carveSlices.push({
          launchId: lid,
          launchCode: launch.jiraIssueKey || launch.launchCode,
          territory: cell.territory,
          channel: cell.channel,
          mediaLossUsd: cell.mediaBudgetUsd,
          reason: `Drop blocked ${cell.territory} ${cell.channel} distribution slice`,
          blockingAssetIds: cell.blockingAssetIds,
        });
      }
    }
  }
  const totalMediaLossUsd = carveSlices.reduce((s, c) => s + c.mediaLossUsd, 0);
  const totalTargetMedia = scopeIds.reduce(
    (s, id) => s + (baseEval.launchEvaluations[id]?.mediaBudgetUsd ?? 0),
    0,
  );
  const preservedMediaUsd = Math.max(0, totalTargetMedia - totalMediaLossUsd);

  const bestCarveOutPlan: CarveOutPlanResult = {
    status: 'OPTIMAL',
    slices: carveSlices,
    totalMediaLossUsd,
    preservedMediaUsd,
    summary: `Dropping ${carveSlices.length} blocked territory/channel slice${carveSlices.length === 1 ? '' : 's'} costs $0 in licensing fees but sacrifices ${formatUsd(totalMediaLossUsd)} in planned media reach.`,
  };

  let recommendedStrategy: MinCostSwapPlan['recommendedStrategy'] = 'TERRITORY_CARVE_OUT';
  if (bestSwapPlan.status === 'OPTIMAL') {
    recommendedStrategy =
      bestSwapPlan.remainingBlockedLaunchIds.length === 0 ? 'ASSET_SWAP' : 'HYBRID';
  } else {
    const hasMissingRelease = initialBlockedLaunchIds.some((lid) =>
      baseEval.launchEvaluations[lid]?.violations.some(
        (v) => v.kind === 'UNKNOWN_MISSING_RELEASE',
      ),
    );
    recommendedStrategy = hasMissingRelease ? 'RELEASE_VERIFICATION' : 'TERRITORY_CARVE_OUT';
  }

  return {
    campaignId: snapshot.campaignId,
    snapshotRevision: snapshot.revision,
    targetLaunchIds: scopeIds,
    initialBlockedLaunchIds,
    initialMediaAtRiskUsd,
    bestSwapPlan,
    bestCarveOutPlan,
    recommendedStrategy,
    comparisonSummary:
      bestSwapPlan.status === 'OPTIMAL'
        ? `${formatUsd(bestSwapPlan.totalSwapCostUsd)} Asset Swap saves ${formatUsd(bestSwapPlan.mediaProtectedUsd)}${bestSwapPlan.roiMultiple ? ` (${bestSwapPlan.roiMultiple.toLocaleString('en-US')}x ROI)` : ''} vs ${formatUsd(totalMediaLossUsd)} Territory Carve-Out loss.`
        : `Verify missing signed talent releases or apply ${formatUsd(totalMediaLossUsd)} Territory Carve-Out.`,
  };
}

// ---------------------------------------------------------------------------
// Three Realistic Business Presets (Hero Q1 Global Launch + Brand + Holiday)
// ---------------------------------------------------------------------------

function createQ1GlobalLaunchSnapshot(): CampaignSnapshot {
  return {
    campaignId: 'camp-q1-global-launch',
    name: 'Q1 Global Product Launch',
    description:
      'Six coordinated regional Jira launches ($4.8M media budget) sharing hero video cutdowns, music sync tracks, localized voiceovers, and partner badges.',
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
    isExample: true,
    revision: 4,
    stamp: 'rw-stamp-q1-rev4',
    referenceDateIso: '2026-01-05',
    brandCategories: ['CONSUMER_ELECTRONICS'],
    workflowGateWiring: {
      mode: 'AUTO_WIRED',
      workflowName: 'MKT Campaign Launch Approval Workflow',
      transitionName: 'Approve for Media Spend',
      message: 'rw-clearance-gate active on Launch Approval transition (fail-closed).',
      checkedAtIso: '2026-01-05T09:15:00.000Z',
    },
    updatedAtIso: '2026-01-05T09:30:00.000Z',
    updatedByAccountId: CURRENT_USER.accountId,
    assets: [
      {
        id: 'AUD-12',
        code: 'AUD-12',
        name: 'Pulse Synth Bed (Regional Split License)',
        kind: 'AUDIO_TRACK',
        roleTag: 'HERO_AUDIO_BED',
        licensor: 'Nordlicht Talent & Sync GmbH',
        releaseStatus: 'SIGNED_VERIFIED',
        releaseAttestation: {
          releaseReference: 'SYNC-2025-8841',
          signerName: 'Klara Lindqvist',
          signedAtIso: '2025-12-12T14:00:00.000Z',
          recordedByAccountId: CURRENT_USER.accountId,
          recordedByDisplayName: CURRENT_USER.displayName,
        },
        grants: [
          {
            id: 'G-AUD12-US',
            grantLabel: 'US Broadcast & Digital Q1',
            territories: ['US'],
            channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL'],
            validFromIso: '2025-12-15',
            validUntilIso: '2026-03-31',
          },
          {
            id: 'G-AUD12-EMEA',
            grantLabel: 'EMEA Short-Window Paid Social Trial',
            territories: ['UK', 'EU', 'DACH'],
            channels: ['PAID_SOCIAL', 'WEB'],
            validFromIso: '2026-01-01',
            validUntilIso: '2026-01-14',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
        notes: 'EMEA Paid Social & Web window expires Jan 14, 2026 (only 1-4d headroom on MKT-103..106).',
      },
      {
        id: 'AUD-19',
        code: 'AUD-19',
        name: 'Horizon Pulse Global Master',
        kind: 'AUDIO_TRACK',
        roleTag: 'HERO_AUDIO_BED',
        licensor: 'Aether Broadcast Library',
        releaseStatus: 'SIGNED_VERIFIED',
        releaseAttestation: {
          releaseReference: 'SYNC-2025-9902-GLOBAL',
          signerName: 'Marcus Vance',
          signedAtIso: '2025-12-18T11:20:00.000Z',
          recordedByAccountId: CURRENT_USER.accountId,
          recordedByDisplayName: CURRENT_USER.displayName,
        },
        grants: [
          {
            id: 'G-AUD19-GLOBAL',
            grantLabel: 'Worldwide All-Media Buyout H1 2026',
            territories: ['GLOBAL'],
            channels: ['WEB', 'PAID_SOCIAL', 'BROADCAST', 'PRINT', 'OOH'],
            validFromIso: '2025-12-01',
            validUntilIso: '2026-06-30',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 1_200,
        replacesAssetIds: ['AUD-12'],
        isBackupPoolAsset: true,
        notes: 'Pre-cleared worldwide backup track ($1,200 incremental buyout through Jun 30, 2026).',
      },
      {
        id: 'AUD-24',
        code: 'AUD-24',
        name: 'Apex Symphony Anthem (Premium Tier)',
        kind: 'AUDIO_TRACK',
        roleTag: 'HERO_AUDIO_BED',
        licensor: 'Universal Production Masters',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'G-AUD24-GLOBAL',
            territories: ['GLOBAL'],
            channels: ['WEB', 'PAID_SOCIAL', 'BROADCAST', 'PRINT', 'OOH'],
            validFromIso: '2025-12-01',
            validUntilIso: '2026-12-31',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 4_800,
        replacesAssetIds: ['AUD-12'],
        isBackupPoolAsset: true,
        notes: 'Higher-cost theatrical backup track ($4,800) pruned by Branch-and-Bound in favor of AUD-19.',
      },
      {
        id: 'VO-01',
        code: 'VO-01',
        name: 'Elena Rostova — Global English Narration',
        kind: 'VOICEOVER_TALENT',
        roleTag: 'HERO_ENGLISH_VO',
        licensor: 'SAG-AFTRA Global Commercials',
        releaseStatus: 'SIGNED_VERIFIED',
        releaseAttestation: {
          releaseReference: 'TAL-2025-4410',
          signerName: 'Elena Rostova',
          signedAtIso: '2025-12-10T16:00:00.000Z',
          recordedByAccountId: CURRENT_USER.accountId,
          recordedByDisplayName: CURRENT_USER.displayName,
        },
        grants: [
          {
            id: 'G-VO01-GLOBAL',
            territories: ['GLOBAL'],
            channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL'],
            validFromIso: '2025-12-01',
            validUntilIso: '2026-09-30',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
      },
      {
        id: 'VO-04',
        code: 'VO-04',
        name: 'Kenji Takahashi — APAC Localized Voiceover',
        kind: 'VOICEOVER_TALENT',
        roleTag: 'APAC_LOCALIZED_VO',
        licensor: 'Tokyo Voice Guild Agency',
        releaseStatus: 'UNSIGNED',
        grants: [
          {
            id: 'G-VO04-APAC',
            territories: ['APAC'],
            channels: ['WEB', 'PAID_SOCIAL', 'BROADCAST'],
            validFromIso: '2026-01-01',
            validUntilIso: '2026-08-31',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
        notes: 'Awaiting countersigned talent release PDF from Tokyo Voice Guild — blocks MKT-102 fail-closed.',
      },
      {
        id: 'LOGO-07',
        code: 'LOGO-07',
        name: 'Kuroda Motors Co-Marketing Partner Badge',
        kind: 'CUSTOMER_LOGO',
        roleTag: 'APAC_PARTNER_LOGO',
        licensor: 'Kuroda Automotive Corp',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'G-LOGO07-APAC',
            territories: ['APAC'],
            channels: ['WEB', 'PAID_SOCIAL'],
            validFromIso: '2025-11-01',
            validUntilIso: '2026-06-30',
          },
        ],
        exclusivityRestrictions: [
          {
            id: 'EX-LOGO07-AUTO',
            category: 'AUTOMOTIVE',
            competitorName: 'Veloce EV Mobility',
            territories: ['APAC'],
            channels: ['WEB', 'PAID_SOCIAL'],
            validFromIso: '2026-01-01',
            validUntilIso: '2026-03-31',
            clauseReference: 'Partner Rider Sec 4.2 (Automotive Holdback)',
          },
        ],
        replacementCostUsd: 0,
        notes: 'Clashes with APAC Automotive co-promotion category on MKT-102.',
      },
      {
        id: 'LOGO-11',
        code: 'LOGO-11',
        name: 'Verified Enterprise Cloud Seal (Neutral Badge)',
        kind: 'CUSTOMER_LOGO',
        roleTag: 'APAC_PARTNER_LOGO',
        licensor: 'Internal Brand Studio (Owned)',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'G-LOGO11-GLOBAL',
            territories: ['GLOBAL'],
            channels: ['WEB', 'PAID_SOCIAL', 'BROADCAST', 'PRINT', 'OOH'],
            validFromIso: '2025-01-01',
            validUntilIso: '2027-12-31',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
        replacesAssetIds: ['LOGO-07'],
        isBackupPoolAsset: true,
        notes: '$0 pre-cleared neutral badge eliminating LOGO-07 Automotive exclusivity clash.',
      },
      {
        id: 'STK-03',
        code: 'STK-03',
        name: 'Aerial Studio Hardware B-Roll Reel',
        kind: 'STOCK_FOOTAGE',
        roleTag: 'PRODUCT_BROLL',
        licensor: 'FrameVault Archival Cinema',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'G-STK03-GLOBAL',
            territories: ['GLOBAL'],
            channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL', 'OOH'],
            validFromIso: '2025-10-01',
            validUntilIso: '2026-12-31',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
      },
      {
        id: 'CLM-01',
        code: 'CLM-01',
        name: 'Benchmark Claim: 3.4x Faster Inference',
        kind: 'LEGAL_CLAIM',
        roleTag: 'BENCHMARK_DISCLOSURE',
        licensor: 'Corporate Legal Substantiation Memo #2025-19',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'G-CLM01-GLOBAL',
            territories: ['GLOBAL'],
            channels: ['WEB', 'PAID_SOCIAL', 'BROADCAST', 'PRINT'],
            validFromIso: '2025-12-01',
            validUntilIso: '2026-07-31',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
      },
      {
        id: 'PHO-02',
        code: 'PHO-02',
        name: 'Industrial Design Hero Key Visuals',
        kind: 'PHOTOGRAPHY',
        roleTag: 'HERO_KEY_VISUAL',
        licensor: 'Atelier Vance Commission (Work-for-Hire)',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'G-PHO02-GLOBAL',
            territories: ['GLOBAL'],
            channels: ['WEB', 'PAID_SOCIAL', 'BROADCAST', 'PRINT', 'OOH'],
            validFromIso: '2025-11-01',
            validUntilIso: '2027-06-30',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
      },
    ],
    deliverables: [
      {
        id: 'VID-HERO-GLOBAL',
        code: 'VID-HERO-GLOBAL',
        name: '60s Global Broadcast & Web Hero Film',
        kind: 'HERO_VIDEO',
        assetIds: ['AUD-12', 'VO-01', 'STK-03', 'PHO-02'],
        durationSeconds: 60,
      },
      {
        id: 'VID-EMEA-CUTDOWN',
        code: 'VID-EMEA-CUTDOWN',
        name: '30s EMEA Paid Social Performance Cutdown',
        kind: 'SOCIAL_CUTDOWN',
        assetIds: ['AUD-12', 'VO-01', 'STK-03', 'CLM-01'],
        durationSeconds: 30,
      },
      {
        id: 'KIT-APAC-SOCIAL',
        code: 'KIT-APAC-SOCIAL',
        name: 'APAC Localized Social & Partner Co-Promo Kit',
        kind: 'SOCIAL_CUTDOWN',
        assetIds: ['VO-04', 'LOGO-07', 'PHO-02', 'CLM-01'],
        durationSeconds: 30,
      },
      {
        id: 'DECK-EXEC-LAUNCH',
        code: 'DECK-EXEC-LAUNCH',
        name: 'Launch Landing Page & Keynote Visual Pack',
        kind: 'LANDING_PAGE',
        assetIds: ['PHO-02', 'CLM-01'],
      },
    ],
    launches: [
      {
        id: 'MKT-101',
        launchCode: 'MKT-101',
        jiraIssueId: '10101',
        jiraIssueKey: 'MKT-101',
        name: 'US Hero Broadcast & Web',
        regionLabel: 'United States',
        territories: ['US'],
        channels: ['BROADCAST', 'WEB'],
        windowStartIso: '2026-01-06',
        windowEndIso: '2026-01-24',
        mediaBudgetUsd: 1_900_000,
        sliceBudgets: [
          { territory: 'US', channel: 'BROADCAST', mediaBudgetUsd: 1_300_000 },
          { territory: 'US', channel: 'WEB', mediaBudgetUsd: 600_000 },
        ],
        deliverableIds: ['VID-HERO-GLOBAL', 'DECK-EXEC-LAUNCH'],
        dependsOnLaunchIds: [],
        competitorCategories: ['CONSUMER_ELECTRONICS'],
        ownerDisplayName: 'Jordan Rivera',
        statusHint: 'PLANNED',
      },
      {
        id: 'MKT-102',
        launchCode: 'MKT-102',
        jiraIssueId: '10102',
        jiraIssueKey: 'MKT-102',
        name: 'APAC Paid Social & Web',
        regionLabel: 'Asia-Pacific',
        territories: ['APAC'],
        channels: ['WEB', 'PAID_SOCIAL'],
        windowStartIso: '2026-01-08',
        windowEndIso: '2026-01-22',
        mediaBudgetUsd: 1_500_000,
        sliceBudgets: [
          { territory: 'APAC', channel: 'PAID_SOCIAL', mediaBudgetUsd: 950_000 },
          { territory: 'APAC', channel: 'WEB', mediaBudgetUsd: 550_000 },
        ],
        deliverableIds: ['KIT-APAC-SOCIAL', 'DECK-EXEC-LAUNCH'],
        dependsOnLaunchIds: [],
        competitorCategories: ['AUTOMOTIVE'],
        ownerDisplayName: 'Sora Takahashi',
        statusHint: 'IN_REVIEW',
      },
      {
        id: 'MKT-103',
        launchCode: 'MKT-103',
        jiraIssueId: '10103',
        jiraIssueKey: 'MKT-103',
        name: 'UK Paid Social & Web',
        regionLabel: 'EMEA · United Kingdom',
        territories: ['UK'],
        channels: ['PAID_SOCIAL', 'WEB'],
        windowStartIso: '2026-01-05',
        windowEndIso: '2026-01-12',
        mediaBudgetUsd: 450_000,
        sliceBudgets: [
          { territory: 'UK', channel: 'PAID_SOCIAL', mediaBudgetUsd: 300_000 },
          { territory: 'UK', channel: 'WEB', mediaBudgetUsd: 150_000 },
        ],
        deliverableIds: ['VID-EMEA-CUTDOWN'],
        dependsOnLaunchIds: ['MKT-104'],
        competitorCategories: ['CONSUMER_ELECTRONICS'],
        ownerDisplayName: 'Imogen Clarke',
        statusHint: 'PLANNED',
      },
      {
        id: 'MKT-104',
        launchCode: 'MKT-104',
        jiraIssueId: '10104',
        jiraIssueKey: 'MKT-104',
        name: 'Germany (DACH) Paid Social',
        regionLabel: 'EMEA · Germany / DACH (Anchor)',
        territories: ['DACH'],
        channels: ['PAID_SOCIAL'],
        windowStartIso: '2026-01-05',
        windowEndIso: '2026-01-10',
        mediaBudgetUsd: 400_000,
        sliceBudgets: [{ territory: 'DACH', channel: 'PAID_SOCIAL', mediaBudgetUsd: 400_000 }],
        deliverableIds: ['VID-EMEA-CUTDOWN'],
        dependsOnLaunchIds: [],
        competitorCategories: ['CONSUMER_ELECTRONICS'],
        seededAgencyRiderText: HERO_AGENCY_RIDER_EMAIL,
        ownerDisplayName: 'Lukas Weber',
        statusHint: 'IN_REVIEW',
      },
      {
        id: 'MKT-105',
        launchCode: 'MKT-105',
        jiraIssueId: '10105',
        jiraIssueKey: 'MKT-105',
        name: 'France & Benelux Paid Social',
        regionLabel: 'EMEA · France / Benelux',
        territories: ['EU'],
        channels: ['PAID_SOCIAL'],
        windowStartIso: '2026-01-07',
        windowEndIso: '2026-01-12',
        mediaBudgetUsd: 300_000,
        sliceBudgets: [{ territory: 'EU', channel: 'PAID_SOCIAL', mediaBudgetUsd: 300_000 }],
        deliverableIds: ['VID-EMEA-CUTDOWN'],
        dependsOnLaunchIds: ['MKT-104'],
        competitorCategories: ['CONSUMER_ELECTRONICS'],
        ownerDisplayName: 'Camille Moreau',
        statusHint: 'PLANNED',
      },
      {
        id: 'MKT-106',
        launchCode: 'MKT-106',
        jiraIssueId: '10106',
        jiraIssueKey: 'MKT-106',
        name: 'Pan-EU Retargeting & Web',
        regionLabel: 'EMEA · Pan-European',
        territories: ['EU'],
        channels: ['PAID_SOCIAL', 'WEB'],
        windowStartIso: '2026-01-08',
        windowEndIso: '2026-01-13',
        mediaBudgetUsd: 250_000,
        sliceBudgets: [
          { territory: 'EU', channel: 'PAID_SOCIAL', mediaBudgetUsd: 160_000 },
          { territory: 'EU', channel: 'WEB', mediaBudgetUsd: 90_000 },
        ],
        deliverableIds: ['VID-EMEA-CUTDOWN'],
        dependsOnLaunchIds: ['MKT-104'],
        competitorCategories: ['CONSUMER_ELECTRONICS'],
        ownerDisplayName: 'Henrik Lind',
        statusHint: 'PLANNED',
      },
    ],
  };
}

function createSummerBrandRebrandSnapshot(): CampaignSnapshot {
  return {
    campaignId: 'camp-summer-brand-rebrand',
    name: 'Global Brand Rebrand Rollout',
    description:
      'Four regional identity launches ($2.1M media spend) across OOH, Print, and Paid Social with fashion likeness exclusivity holds.',
    presetId: 'summer-brand-rebrand',
    projectKey: 'BRD',
    isExample: true,
    revision: 4,
    stamp: 'rw-stamp-brd-rev4',
    referenceDateIso: '2026-05-25',
    brandCategories: ['LUXURY_RETAIL'],
    workflowGateWiring: {
      mode: 'AUTO_WIRED',
      workflowName: 'BRD Brand Launch Gate',
      transitionName: 'Release to Media Buying',
      message: 'rw-clearance-gate active on Brand Rollout workflow.',
      checkedAtIso: '2026-05-25T08:00:00.000Z',
    },
    updatedAtIso: '2026-05-25T08:30:00.000Z',
    updatedByAccountId: CURRENT_USER.accountId,
    assets: [
      {
        id: 'TAL-31',
        code: 'TAL-31',
        name: 'Celine Moreau — Ambassador Portrait Series',
        kind: 'LIKENESS_TALENT',
        roleTag: 'BRAND_AMBASSADOR_PORTRAIT',
        licensor: 'Maison Talent Paris',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'G-TAL31-WEST',
            territories: ['US', 'UK', 'EU', 'DACH'],
            channels: ['OOH', 'PRINT', 'PAID_SOCIAL', 'WEB'],
            validFromIso: '2026-05-15',
            validUntilIso: '2026-06-12',
          },
          {
            id: 'G-TAL31-APAC',
            territories: ['APAC'],
            channels: ['PAID_SOCIAL', 'WEB'],
            validFromIso: '2026-05-15',
            validUntilIso: '2026-07-31',
          },
        ],
        exclusivityRestrictions: [
          {
            id: 'EX-TAL31-LUX',
            category: 'LUXURY_RETAIL',
            competitorName: 'Maison Valmont',
            territories: ['APAC'],
            channels: ['PAID_SOCIAL'],
            validFromIso: '2026-06-01',
            validUntilIso: '2026-08-31',
            clauseReference: 'Ambassador Rider 7.1',
          },
        ],
        replacementCostUsd: 0,
      },
      {
        id: 'PHO-38',
        code: 'PHO-38',
        name: 'Architectural Monolith Editorial Stills',
        kind: 'PHOTOGRAPHY',
        roleTag: 'BRAND_AMBASSADOR_PORTRAIT',
        licensor: 'Studio Zurich Owned Commission',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'G-PHO38-GLOBAL',
            territories: ['GLOBAL'],
            channels: ['OOH', 'PRINT', 'PAID_SOCIAL', 'WEB', 'BROADCAST'],
            validFromIso: '2026-05-01',
            validUntilIso: '2027-05-01',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 1_850,
        replacesAssetIds: ['TAL-31'],
        isBackupPoolAsset: true,
      },
    ],
    deliverables: [
      {
        id: 'KV-REBRAND-OOH',
        code: 'KV-REBRAND-OOH',
        name: 'Flagship OOH & Print Key Visual Suite',
        kind: 'PRINT_KEY_VISUAL',
        assetIds: ['TAL-31'],
      },
    ],
    launches: [
      {
        id: 'BRD-201',
        launchCode: 'BRD-201',
        jiraIssueKey: 'BRD-201',
        name: 'US Flagship OOH & Web Takeover',
        regionLabel: 'United States',
        territories: ['US'],
        channels: ['OOH', 'WEB'],
        windowStartIso: '2026-05-28',
        windowEndIso: '2026-06-08',
        mediaBudgetUsd: 750_000,
        deliverableIds: ['KV-REBRAND-OOH'],
        dependsOnLaunchIds: [],
        competitorCategories: ['LUXURY_RETAIL'],
      },
      {
        id: 'BRD-202',
        launchCode: 'BRD-202',
        jiraIssueKey: 'BRD-202',
        name: 'UK Print & Paid Social Launch',
        regionLabel: 'United Kingdom',
        territories: ['UK'],
        channels: ['PRINT', 'PAID_SOCIAL'],
        windowStartIso: '2026-05-29',
        windowEndIso: '2026-06-09',
        mediaBudgetUsd: 450_000,
        deliverableIds: ['KV-REBRAND-OOH'],
        dependsOnLaunchIds: ['BRD-203'],
        competitorCategories: ['LUXURY_RETAIL'],
      },
      {
        id: 'BRD-203',
        launchCode: 'BRD-203',
        jiraIssueKey: 'BRD-203',
        name: 'EU & DACH Editorial Print Wave',
        regionLabel: 'EU & DACH',
        territories: ['EU', 'DACH'],
        channels: ['PRINT', 'OOH'],
        windowStartIso: '2026-05-28',
        windowEndIso: '2026-06-09',
        mediaBudgetUsd: 500_000,
        deliverableIds: ['KV-REBRAND-OOH'],
        dependsOnLaunchIds: [],
        competitorCategories: ['LUXURY_RETAIL'],
      },
      {
        id: 'BRD-204',
        launchCode: 'BRD-204',
        jiraIssueKey: 'BRD-204',
        name: 'APAC Digital & Paid Social Reveal',
        regionLabel: 'Asia-Pacific',
        territories: ['APAC'],
        channels: ['PAID_SOCIAL', 'WEB'],
        windowStartIso: '2026-06-02',
        windowEndIso: '2026-06-18',
        mediaBudgetUsd: 400_000,
        deliverableIds: ['KV-REBRAND-OOH'],
        dependsOnLaunchIds: [],
        competitorCategories: ['LUXURY_RETAIL'],
      },
    ],
  };
}

function createHolidayBroadcastSnapshot(): CampaignSnapshot {
  return {
    campaignId: 'camp-holiday-broadcast',
    name: 'Q4 Broadcast & Paid Social Blitz',
    description:
      'High-stakes holiday TV & Paid Social wave ($3.2M media budget) balancing broadcast music sync expiry cliffs.',
    presetId: 'holiday-broadcast',
    projectKey: 'HOL',
    isExample: true,
    revision: 4,
    stamp: 'rw-stamp-hol-rev4',
    referenceDateIso: '2026-11-20',
    brandCategories: ['CONSUMER_ELECTRONICS'],
    workflowGateWiring: {
      mode: 'AUTO_WIRED',
      workflowName: 'HOL Broadcast Release Workflow',
      transitionName: 'Traffic Broadcast Masters',
      message: 'rw-clearance-gate active on Broadcast Traffic transition.',
      checkedAtIso: '2026-11-20T09:00:00.000Z',
    },
    updatedAtIso: '2026-11-20T09:20:00.000Z',
    updatedByAccountId: CURRENT_USER.accountId,
    assets: [
      {
        id: 'AUD-81',
        code: 'AUD-81',
        name: 'Winter Bells Orchestral Sync',
        kind: 'AUDIO_TRACK',
        roleTag: 'HOLIDAY_SYNC_BED',
        licensor: ' Crown Sync Licensing Ltd',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'G-AUD81-USUK',
            territories: ['US', 'UK'],
            channels: ['BROADCAST', 'PAID_SOCIAL', 'WEB'],
            validFromIso: '2026-11-15',
            validUntilIso: '2026-12-26',
          },
          {
            id: 'G-AUD81-DACH',
            territories: ['DACH'],
            channels: ['PAID_SOCIAL', 'WEB'],
            validFromIso: '2026-11-15',
            validUntilIso: '2026-12-05',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
      },
      {
        id: 'AUD-89',
        code: 'AUD-89',
        name: 'Northern Star Global Broadcast Master',
        kind: 'AUDIO_TRACK',
        roleTag: 'HOLIDAY_SYNC_BED',
        licensor: 'Aether Broadcast Library',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'G-AUD89-GLOBAL',
            territories: ['GLOBAL'],
            channels: ['BROADCAST', 'PAID_SOCIAL', 'WEB', 'OOH', 'PRINT'],
            validFromIso: '2026-11-01',
            validUntilIso: '2027-02-28',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 2_400,
        replacesAssetIds: ['AUD-81'],
        isBackupPoolAsset: true,
      },
    ],
    deliverables: [
      {
        id: 'SPOT-HOL-30',
        code: 'SPOT-HOL-30',
        name: '30s Holiday Broadcast & Social Master',
        kind: 'BROADCAST_SPOT',
        assetIds: ['AUD-81'],
        durationSeconds: 30,
      },
    ],
    launches: [
      {
        id: 'HOL-301',
        launchCode: 'HOL-301',
        jiraIssueKey: 'HOL-301',
        name: 'US Prime-Time Broadcast Blitz',
        regionLabel: 'United States',
        territories: ['US'],
        channels: ['BROADCAST', 'PAID_SOCIAL'],
        windowStartIso: '2026-11-24',
        windowEndIso: '2026-12-22',
        mediaBudgetUsd: 1_600_000,
        deliverableIds: ['SPOT-HOL-30'],
        dependsOnLaunchIds: [],
        competitorCategories: ['CONSUMER_ELECTRONICS'],
      },
      {
        id: 'HOL-302',
        launchCode: 'HOL-302',
        jiraIssueKey: 'HOL-302',
        name: 'UK Holiday TV & Paid Social',
        regionLabel: 'United Kingdom',
        territories: ['UK'],
        channels: ['BROADCAST', 'PAID_SOCIAL'],
        windowStartIso: '2026-11-25',
        windowEndIso: '2026-12-22',
        mediaBudgetUsd: 750_000,
        deliverableIds: ['SPOT-HOL-30'],
        dependsOnLaunchIds: [],
        competitorCategories: ['CONSUMER_ELECTRONICS'],
      },
      {
        id: 'HOL-303',
        launchCode: 'HOL-303',
        jiraIssueKey: 'HOL-303',
        name: 'DACH Advent Paid Social Wave',
        regionLabel: 'Germany / DACH',
        territories: ['DACH'],
        channels: ['PAID_SOCIAL', 'WEB'],
        windowStartIso: '2026-11-23',
        windowEndIso: '2026-12-03',
        mediaBudgetUsd: 450_000,
        deliverableIds: ['SPOT-HOL-30'],
        dependsOnLaunchIds: [],
        competitorCategories: ['CONSUMER_ELECTRONICS'],
      },
      {
        id: 'HOL-304',
        launchCode: 'HOL-304',
        jiraIssueKey: 'HOL-304',
        name: 'APAC Year-End Digital Wave',
        regionLabel: 'Asia-Pacific',
        territories: ['APAC'],
        channels: ['PAID_SOCIAL', 'WEB'],
        windowStartIso: '2026-11-26',
        windowEndIso: '2026-12-18',
        mediaBudgetUsd: 400_000,
        deliverableIds: ['SPOT-HOL-30'],
        dependsOnLaunchIds: [],
        competitorCategories: ['CONSUMER_ELECTRONICS'],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// In-Memory Standalone Campaign Store with 4 Seeded SHA-256 Genesis Frames
// ---------------------------------------------------------------------------

interface StoredCampaignRecord {
  snapshot: CampaignSnapshot;
  events: AuditEventRecord[];
  stagedDrafts: StagedRemediationDraft[];
  driftAlerts: DriftAlertSummary[];
}

const store = new Map<Id, StoredCampaignRecord>();
let activeCampaignId: Id = 'camp-q1-global-launch';
let storeInitializedPromise: Promise<void> | null = null;

async function appendLedgerEvent(
  events: AuditEventRecord[],
  input: {
    timestampIso: string;
    actionType: AuditActionType;
    summary: string;
    snapshot: CampaignSnapshot;
    deltas: AuditEventDelta[];
  },
): Promise<AuditEventRecord> {
  const sequence = events.length + 1;
  const previousHash =
    events.length === 0 ? '0'.repeat(64) : events[events.length - 1].eventHash;
  const eventHash = await computeCanonicalAuditHash({
    sequence,
    timestampIso: input.timestampIso,
    actorAccountId: CURRENT_USER.accountId,
    actionType: input.actionType,
    summary: input.summary,
    snapshotRevision: input.snapshot.revision,
    previousHash,
  });
  const record: AuditEventRecord = {
    sequence,
    timestampIso: input.timestampIso,
    actorAccountId: CURRENT_USER.accountId,
    actorDisplayName: CURRENT_USER.displayName,
    actionType: input.actionType,
    summary: input.summary,
    snapshotRevision: input.snapshot.revision,
    previousHash,
    eventHash,
    deltas: input.deltas,
    snapshotAfter: cloneSnapshot(input.snapshot),
  };
  events.push(record);
  return record;
}

async function seedFourGenesisFrames(baseSnapshot: CampaignSnapshot): Promise<StoredCampaignRecord> {
  const events: AuditEventRecord[] = [];

  // Frame #1: Initial seed (before APAC partner badge attachment, rev 1)
  const snap1 = cloneSnapshot(baseSnapshot);
  snap1.revision = 1;
  snap1.stamp = `${baseSnapshot.campaignId}-rev1`;
  await appendLedgerEvent(events, {
    timestampIso: '2026-01-05T09:00:00.000Z',
    actionType: 'CAMPAIGN_SEEDED',
    summary: `Seeded ${baseSnapshot.name} (${baseSnapshot.launches.length} regional Jira launches, ${baseSnapshot.assets.length} licensed assets).`,
    snapshot: snap1,
    deltas: [
      {
        entityKind: 'CAMPAIGN',
        entityId: baseSnapshot.campaignId,
        field: 'presetId',
        after: baseSnapshot.presetId ?? 'custom',
      },
    ],
  });

  // Frame #2: Auto-wired rw-clearance-gate workflow validator (rev 2)
  const snap2 = cloneSnapshot(baseSnapshot);
  snap2.revision = 2;
  snap2.stamp = `${baseSnapshot.campaignId}-rev2`;
  await appendLedgerEvent(events, {
    timestampIso: '2026-01-05T09:10:00.000Z',
    actionType: 'WORKFLOW_GATE_WIRED',
    summary: `Wired rw-clearance-gate onto ${baseSnapshot.projectKey} launch approval workflow transition.`,
    snapshot: snap2,
    deltas: [
      {
        entityKind: 'CAMPAIGN',
        entityId: baseSnapshot.campaignId,
        field: 'workflowGateWiring',
        before: 'UNWIRED',
        after: 'AUTO_WIRED',
      },
    ],
  });

  // Frame #3: Bound Jira issues & projected com.rightswindow.clearance (rev 3)
  const snap3 = cloneSnapshot(baseSnapshot);
  snap3.revision = 3;
  snap3.stamp = `${baseSnapshot.campaignId}-rev3`;
  await appendLedgerEvent(events, {
    timestampIso: '2026-01-05T09:20:00.000Z',
    actionType: 'LAUNCH_BOUND',
    summary: `Bound ${baseSnapshot.launches.map((l) => l.jiraIssueKey || l.launchCode).join(', ')} and projected fail-closed 4D clearance properties.`,
    snapshot: snap3,
    deltas: baseSnapshot.launches.slice(0, 3).map((l) => ({
      entityKind: 'LAUNCH',
      entityId: l.id,
      field: 'jiraIssueKey',
      after: l.jiraIssueKey || l.launchCode,
    })),
  });

  // Frame #4: Baseline 4D headroom & agency rider intake audit (rev 4 — Live Head)
  const snap4 = cloneSnapshot(baseSnapshot);
  snap4.revision = 4;
  snap4.stamp = `${baseSnapshot.campaignId}-rev4`;
  await appendLedgerEvent(events, {
    timestampIso: '2026-01-05T09:30:00.000Z',
    actionType: 'RIDER_AUDITED',
    summary:
      baseSnapshot.presetId === 'q1-global-launch'
        ? 'Recorded baseline 4D evaluation: EMEA AUD-12 window tight (Jan 14 expiry, 1-4d headroom); APAC MKT-102 fail-closed on VO-04 release & LOGO-07 exclusivity.'
        : `Completed baseline 4D territory, channel, expiry, and exclusivity proof across ${baseSnapshot.projectKey}.`,
    snapshot: snap4,
    deltas: [
      {
        entityKind: 'CAMPAIGN',
        entityId: baseSnapshot.campaignId,
        field: 'revision',
        before: '3',
        after: '4',
      },
    ],
  });

  return {
    snapshot: snap4,
    events,
    stagedDrafts: [],
    driftAlerts: [],
  };
}

async function ensureStoreInitialized(): Promise<void> {
  if (!storeInitializedPromise) {
    storeInitializedPromise = (async () => {
      const q1 = await seedFourGenesisFrames(createQ1GlobalLaunchSnapshot());
      const brd = await seedFourGenesisFrames(createSummerBrandRebrandSnapshot());
      const hol = await seedFourGenesisFrames(createHolidayBroadcastSnapshot());
      store.set(q1.snapshot.campaignId, q1);
      store.set(brd.snapshot.campaignId, brd);
      store.set(hol.snapshot.campaignId, hol);
    })();
  }
  await storeInitializedPromise;
}

export async function resetStandaloneMockState(): Promise<void> {
  store.clear();
  storeInitializedPromise = null;
  activeCampaignId = 'camp-q1-global-launch';
  await ensureStoreInitialized();
}

function buildLiveJiraIssues(snapshot: CampaignSnapshot): Record<string, JiraIssueLiveStatus> {
  const out: Record<string, JiraIssueLiveStatus> = {};
  for (const launch of snapshot.launches) {
    const key = launch.jiraIssueKey || launch.launchCode;
    out[key] = {
      issueId: launch.jiraIssueId || `id-${key}`,
      issueKey: key,
      summary: `[RightsWindow Example] ${launch.name} (${launch.regionLabel})`,
      statusName: launch.statusHint === 'IN_REVIEW' ? 'In Legal Review' : 'Ready for Clearance',
      statusCategoryKey: launch.statusHint === 'IN_REVIEW' ? 'indeterminate' : 'new',
      dueDate: launch.windowEndIso,
      accessible: true,
    };
  }
  return out;
}

async function buildCampaignView(record: StoredCampaignRecord): Promise<CampaignViewPayload> {
  const clearanceSummary = await evaluateCampaign4D(record.snapshot);
  const headEventHash =
    record.events[record.events.length - 1]?.eventHash ?? '0'.repeat(64);
  return {
    snapshot: cloneSnapshot(record.snapshot),
    clearanceSummary,
    liveJiraIssues: buildLiveJiraIssues(record.snapshot),
    stagedDrafts: [...record.stagedDrafts],
    headEventHash,
    eventCount: record.events.length,
    activeDriftAlerts: [...record.driftAlerts],
    failedOutboxCount: 0,
    evaluatedAtIso: clearanceSummary.evaluatedAtIso,
  };
}

async function buildCampaignSummary(record: StoredCampaignRecord): Promise<CampaignSummary> {
  const summary = await evaluateCampaign4D(record.snapshot);
  return {
    campaignId: record.snapshot.campaignId,
    name: record.snapshot.name,
    presetId: record.snapshot.presetId,
    projectKey: record.snapshot.projectKey,
    isExample: record.snapshot.isExample,
    revision: record.snapshot.revision,
    launchCount: summary.totalLaunchCount,
    clearedLaunchCount: summary.clearedLaunchCount,
    blockedLaunchCount: summary.blockedLaunchCount,
    expiringSoonCount: summary.expiringSoonLaunchCount,
    totalMediaBudgetUsd: summary.totalMediaBudgetUsd,
    mediaAtRiskUsd: summary.mediaAtRiskUsd,
    hasExclusivityClash: summary.hasAnyExclusivityClash,
    headEventHash: record.events[record.events.length - 1]?.eventHash ?? '0'.repeat(64),
  };
}

function getRecordOrDefault(campaignId?: Id): StoredCampaignRecord | undefined {
  if (campaignId && store.has(campaignId)) {
    return store.get(campaignId);
  }
  if (store.has(activeCampaignId)) {
    return store.get(activeCampaignId);
  }
  return store.values().next().value;
}

function applySingleRiderAmendment(snapshot: CampaignSnapshot, am: RightsRiderAmendment): string | null {
  if (am.kind === 'SLIP_LAUNCH_DATE') {
    const launch = am.launchId ? findLaunchByKeyOrId(snapshot, am.launchId) : snapshot.launches[0];
    if (!launch) return `Unknown launch ${am.launchId ?? '(unspecified)'}`;
    const days = am.slipDays ?? 0;
    launch.windowStartIso = addDaysIso(launch.windowStartIso, days);
    launch.windowEndIso = addDaysIso(launch.windowEndIso, days);
    return null;
  }

  const asset = snapshot.assets.find(
    (a) => a.id === am.assetId || a.code.toLowerCase() === (am.assetId ?? '').toLowerCase(),
  );
  if (!asset) {
    return `Unknown atomic asset "${am.assetId ?? 'unspecified'}" (fail-closed validation).`;
  }

  switch (am.kind) {
    case 'RESTRICT_WINDOW':
    case 'EXTEND_WINDOW': {
      if (!am.newValidUntilIso && !am.newValidFromIso) {
        return `Missing newValidFromIso/newValidUntilIso on ${am.id}`;
      }
      for (const g of asset.grants) {
        const matchesTerr =
          !am.territories ||
          am.territories.length === 0 ||
          am.territories.some((t) => grantCoversTerritory(g, t));
        const matchesChan =
          !am.channels ||
          am.channels.length === 0 ||
          am.channels.some((c) => grantCoversChannel(g, c));
        if (matchesTerr && matchesChan) {
          if (am.newValidFromIso) g.validFromIso = am.newValidFromIso;
          if (am.newValidUntilIso) g.validUntilIso = am.newValidUntilIso;
        }
      }
      return null;
    }
    case 'EXCLUDE_TERRITORY_CHANNEL': {
      for (const g of asset.grants) {
        if (am.territories && am.territories.length > 0) {
          const matchesChan =
            !am.channels ||
            am.channels.length === 0 ||
            am.channels.some((c) => grantCoversChannel(g, c));
          if (matchesChan) {
            g.excludedTerritories = Array.from(
              new Set([...(g.excludedTerritories ?? []), ...am.territories]),
            );
          }
        } else if (am.channels && am.channels.length > 0) {
          g.excludedChannels = Array.from(
            new Set([...(g.excludedChannels ?? []), ...am.channels]),
          );
        }
      }
      return null;
    }
    case 'REVOKE_ASSET': {
      asset.releaseStatus = 'REVOKED';
      return null;
    }
    case 'REQUIRE_RELEASE_REVERIFICATION': {
      asset.releaseStatus = 'PENDING_LEGAL';
      return null;
    }
    case 'ADD_EXCLUSIVITY': {
      const cat = am.competitorCategory ?? 'CONSUMER_ELECTRONICS';
      asset.exclusivityRestrictions.push({
        id: `excl-${am.id}`,
        category: cat,
        competitorName: am.competitorName ?? 'Amended Agency Holdback',
        territories: am.territories && am.territories.length > 0 ? am.territories : ['EU', 'DACH'],
        channels: am.channels && am.channels.length > 0 ? am.channels : ['PAID_SOCIAL'],
        validFromIso: am.newValidFromIso ?? '2026-01-01',
        validUntilIso: am.newValidUntilIso ?? '2026-03-31',
        clauseReference: `Rider Amendment ${am.id}`,
      });
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// Standalone Mock RPC Dispatcher (Implements All 25 ResolverMethodMap Methods)
// ---------------------------------------------------------------------------

export async function invokeStandaloneMock<M extends ResolverMethodName>(
  method: M,
  rawReq: ResolverMethodMap[M]['req'],
): Promise<ResolverMethodMap[M]['res']> {
  await ensureStoreInitialized();

  switch (method) {
    case 'getBootstrap': {
      const req = rawReq as ResolverMethodMap['getBootstrap']['req'];
      const urlParams =
        typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
      const forceEmpty = urlParams?.get('empty') === '1';

      if (forceEmpty) {
        const emptyRes: BootstrapResponse = {
          currentUser: CURRENT_USER,
          appAri: APP_ARI,
          mcpEndpointUrl: MCP_ENDPOINT_URL,
          campaigns: [],
        };
        return emptyRes as ResolverMethodMap[M]['res'];
      }

      if (req.campaignId && store.has(req.campaignId)) {
        activeCampaignId = req.campaignId;
      } else if (req.projectKey) {
        for (const rec of store.values()) {
          if (rec.snapshot.projectKey.toLowerCase() === req.projectKey.toLowerCase()) {
            activeCampaignId = rec.snapshot.campaignId;
            break;
          }
        }
      }

      const campaigns: CampaignSummary[] = [];
      for (const rec of store.values()) {
        campaigns.push(await buildCampaignSummary(rec));
      }

      let boundLaunchForIssue: BootstrapResponse['boundLaunchForIssue'];
      if (req.issueKey) {
        for (const rec of store.values()) {
          const found = findLaunchByKeyOrId(rec.snapshot, req.issueKey);
          if (found) {
            activeCampaignId = rec.snapshot.campaignId;
            const summary = await evaluateCampaign4D(rec.snapshot);
            boundLaunchForIssue = {
              campaignId: rec.snapshot.campaignId,
              launchId: found.id,
              evaluation: summary.launchEvaluations[found.id],
            };
            break;
          }
        }
      }

      const activeRec = getRecordOrDefault(activeCampaignId);
      const activeCampaign = activeRec ? await buildCampaignView(activeRec) : undefined;

      const res: BootstrapResponse = {
        currentUser: CURRENT_USER,
        appAri: APP_ARI,
        mcpEndpointUrl: MCP_ENDPOINT_URL,
        campaigns,
        activeCampaign,
        boundLaunchForIssue,
      };
      return res as ResolverMethodMap[M]['res'];
    }

    case 'listCompatibleProjects': {
      const res: CompatibleProjectsResponse = {
        projects: [
          {
            id: '10010',
            key: 'MKT',
            name: 'Global Marketing Launches (Business)',
            style: 'classic',
            projectTypeKey: 'business',
            issueTypeId: '10001',
            issueTypeName: 'Campaign Launch',
            supportsDueDate: true,
          },
          {
            id: '10011',
            key: 'BRD',
            name: 'Brand & Creative Ops (Business)',
            style: 'next-gen',
            projectTypeKey: 'business',
            issueTypeId: '10002',
            issueTypeName: 'Task',
            supportsDueDate: true,
          },
          {
            id: '10012',
            key: 'HOL',
            name: 'Broadcast Media Traffic',
            style: 'classic',
            projectTypeKey: 'business',
            issueTypeId: '10001',
            issueTypeName: 'Campaign Launch',
            supportsDueDate: true,
          },
        ],
        filteredNotes: [],
        fetchedAtIso: new Date().toISOString(),
      };
      return res as ResolverMethodMap[M]['res'];
    }

    case 'getCampaignState': {
      const req = rawReq as ResolverMethodMap['getCampaignState']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      activeCampaignId = rec.snapshot.campaignId;
      return (await buildCampaignView(rec)) as ResolverMethodMap[M]['res'];
    }

    case 'evaluateLaunch': {
      const req = rawReq as ResolverMethodMap['evaluateLaunch']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      const launch = findLaunchByKeyOrId(rec.snapshot, req.launchId) ?? rec.snapshot.launches[0];
      const summary = await evaluateCampaign4D(rec.snapshot);
      return summary.launchEvaluations[launch.id] as ResolverMethodMap[M]['res'];
    }

    case 'simulateDateSlip': {
      const req = rawReq as ResolverMethodMap['simulateDateSlip']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      const anchor = findLaunchByKeyOrId(rec.snapshot, req.launchId) ?? rec.snapshot.launches[0];
      const cascade = req.cascadeDependents !== false;

      const beforeEval = await evaluateCampaign4D(rec.snapshot);
      const { slipped, affectedIds } = applyDateSlipToClone(
        rec.snapshot,
        anchor.id,
        req.slipDays,
        cascade,
      );
      const afterEval = await evaluateCampaign4D(slipped);

      const newlyBlockedLaunchIds: Id[] = [];
      const alreadyBlockedLaunchIds: Id[] = [];
      const stillClearedLaunchIds: Id[] = [];
      let newlyExposedMediaUsd = 0;

      const launchDeltas: LaunchSlipDelta[] = rec.snapshot.launches.map((beforeLaunch) => {
        const afterLaunch = slipped.launches.find((l) => l.id === beforeLaunch.id)!;
        const bEv = beforeEval.launchEvaluations[beforeLaunch.id];
        const aEv = afterEval.launchEvaluations[beforeLaunch.id];
        const newlyBlocked = bEv.isCleared && !aEv.isCleared;

        if (newlyBlocked) {
          newlyBlockedLaunchIds.push(beforeLaunch.id);
          newlyExposedMediaUsd += beforeLaunch.mediaBudgetUsd;
        } else if (!bEv.isCleared && !aEv.isCleared) {
          alreadyBlockedLaunchIds.push(beforeLaunch.id);
        } else if (aEv.isCleared) {
          stillClearedLaunchIds.push(beforeLaunch.id);
        }

        return {
          launchId: beforeLaunch.id,
          launchCode: beforeLaunch.launchCode,
          jiraIssueKey: beforeLaunch.jiraIssueKey,
          beforeStartIso: beforeLaunch.windowStartIso,
          beforeEndIso: beforeLaunch.windowEndIso,
          afterStartIso: afterLaunch.windowStartIso,
          afterEndIso: afterLaunch.windowEndIso,
          cascadedFromLaunchId:
            affectedIds.includes(beforeLaunch.id) && beforeLaunch.id !== anchor.id
              ? anchor.id
              : undefined,
          beforeState: bEv.clearanceState,
          afterState: aEv.clearanceState,
          wasCleared: bEv.isCleared,
          isClearedAfter: aEv.isCleared,
          newlyBlocked,
          mediaBudgetUsd: beforeLaunch.mediaBudgetUsd,
          newViolationCount: Math.max(0, aEv.violations.length - bEv.violations.length),
          primaryWitnessPath:
            aEv.violations[0]?.witness.formattedPath ??
            `${beforeLaunch.launchCode} → CLEARED`,
          blockingAssetIds: aEv.blockedAssetIds,
        };
      });

      // Tripwire assets across newly blocked launches
      const tripwireMap = new Map<Id, TripwireAssetHit>();
      for (const lid of newlyBlockedLaunchIds) {
        const aEv = afterEval.launchEvaluations[lid];
        const launch = slipped.launches.find((l) => l.id === lid)!;
        for (const v of aEv.violations) {
          const asset = slipped.assets.find((a) => a.id === v.assetId);
          if (!asset) continue;
          const existing = tripwireMap.get(asset.id);
          if (!existing) {
            tripwireMap.set(asset.id, {
              assetId: asset.id,
              assetCode: asset.code,
              assetName: asset.name,
              expiryIso: v.grantValidUntilIso ?? aEv.earliestExpiryIso,
              triggeredLaunchIds: [lid],
              triggeredLaunchCodes: [launch.jiraIssueKey || launch.launchCode],
              exposedMediaUsd: launch.mediaBudgetUsd,
              primaryViolationKind: v.kind,
              witnessPath: v.witness.formattedPath,
            });
          } else if (!existing.triggeredLaunchIds.includes(lid)) {
            existing.triggeredLaunchIds.push(lid);
            existing.triggeredLaunchCodes.push(launch.jiraIssueKey || launch.launchCode);
            existing.exposedMediaUsd += launch.mediaBudgetUsd;
          }
        }
      }

      const recommendedSwapPlan =
        req.includeSwapPreview !== false
          ? await runMinCostOptimizer(
              slipped,
              newlyBlockedLaunchIds.length > 0 ? newlyBlockedLaunchIds : affectedIds,
            )
          : undefined;

      const tripwireAssets = Array.from(tripwireMap.values());
      const result: SlipSimulationResult = {
        campaignId: rec.snapshot.campaignId,
        snapshotRevision: rec.snapshot.revision,
        anchorLaunchId: anchor.id,
        anchorLaunchCode: anchor.jiraIssueKey || anchor.launchCode,
        slipDays: req.slipDays,
        cascadeDependents: cascade,
        affectedLaunchIds: affectedIds,
        newlyBlockedLaunchIds,
        alreadyBlockedLaunchIds,
        stillClearedLaunchIds,
        totalMediaAtRiskUsd: afterEval.mediaAtRiskUsd,
        newlyExposedMediaUsd,
        tripwireAssets,
        launchDeltas,
        recommendedSwapPlan,
        summary:
          newlyBlockedLaunchIds.length > 0
            ? `Slipping ${anchor.jiraIssueKey || anchor.launchCode} by ${req.slipDays >= 0 ? `+${req.slipDays}` : req.slipDays}d snaps ${tripwireAssets.map((t) => t.assetCode).join(', ')} and blocks ${newlyBlockedLaunchIds.length} launches (${formatUsd(newlyExposedMediaUsd)} media at risk).`
            : `Slipping ${anchor.jiraIssueKey || anchor.launchCode} by ${req.slipDays >= 0 ? `+${req.slipDays}` : req.slipDays}d triggers zero new rights tripwires.`,
      };
      return result as ResolverMethodMap[M]['res'];
    }

    case 'simulateRevocation': {
      const req = rawReq as ResolverMethodMap['simulateRevocation']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      const beforeEval = await evaluateCampaign4D(rec.snapshot);
      const mutated = cloneSnapshot(rec.snapshot);
      const asset =
        mutated.assets.find((a) => a.id === req.assetId || a.code === req.assetId) ??
        mutated.assets[0];

      if (req.revokeEntireAsset) {
        asset.releaseStatus = 'REVOKED';
      } else {
        for (const g of asset.grants) {
          if (req.revokedTerritories && req.revokedTerritories.length > 0) {
            g.excludedTerritories = Array.from(
              new Set([...(g.excludedTerritories ?? []), ...req.revokedTerritories]),
            );
          }
          if (req.revokedChannels && req.revokedChannels.length > 0) {
            g.excludedChannels = Array.from(
              new Set([...(g.excludedChannels ?? []), ...req.revokedChannels]),
            );
          }
          if (req.effectiveFromIso && req.effectiveFromIso <= g.validUntilIso) {
            g.validUntilIso = addDaysIso(req.effectiveFromIso, -1);
          }
        }
      }
      if (req.addedExclusivity) {
        asset.exclusivityRestrictions.push(req.addedExclusivity);
      }

      const afterEval = await evaluateCampaign4D(mutated);
      const newlyBlockedLaunchIds: Id[] = [];
      const totalBlockedLaunchIds: Id[] = [];
      let newlyExposedMediaUsd = 0;

      const launchDeltas: LaunchSlipDelta[] = rec.snapshot.launches.map((l) => {
        const bEv = beforeEval.launchEvaluations[l.id];
        const aEv = afterEval.launchEvaluations[l.id];
        const newlyBlocked = bEv.isCleared && !aEv.isCleared;
        if (newlyBlocked) {
          newlyBlockedLaunchIds.push(l.id);
          newlyExposedMediaUsd += l.mediaBudgetUsd;
        }
        if (!aEv.isCleared) {
          totalBlockedLaunchIds.push(l.id);
        }
        return {
          launchId: l.id,
          launchCode: l.launchCode,
          jiraIssueKey: l.jiraIssueKey,
          beforeStartIso: l.windowStartIso,
          beforeEndIso: l.windowEndIso,
          afterStartIso: l.windowStartIso,
          afterEndIso: l.windowEndIso,
          beforeState: bEv.clearanceState,
          afterState: aEv.clearanceState,
          wasCleared: bEv.isCleared,
          isClearedAfter: aEv.isCleared,
          newlyBlocked,
          mediaBudgetUsd: l.mediaBudgetUsd,
          newViolationCount: Math.max(0, aEv.violations.length - bEv.violations.length),
          primaryWitnessPath: aEv.violations[0]?.witness.formattedPath ?? `${l.launchCode} → CLEARED`,
          blockingAssetIds: aEv.blockedAssetIds,
        };
      });

      const impactedDeliverableIds = mutated.deliverables
        .filter((d) => d.assetIds.includes(asset.id))
        .map((d) => d.id);
      const recommendedSwapPlan =
        req.includeSwapPreview !== false
          ? await runMinCostOptimizer(
              mutated,
              newlyBlockedLaunchIds.length > 0 ? newlyBlockedLaunchIds : totalBlockedLaunchIds,
            )
          : undefined;

      const res: RevocationSimulationResult = {
        campaignId: rec.snapshot.campaignId,
        snapshotRevision: rec.snapshot.revision,
        assetId: asset.id,
        assetCode: asset.code,
        assetName: asset.name,
        revocationDescription: req.revokeEntireAsset
          ? `Full license revocation of ${asset.code}`
          : `Revoke ${asset.code} in ${(req.revokedTerritories ?? ['ALL']).join('/')} × ${(req.revokedChannels ?? ['ALL']).join('/')}`,
        impactedDeliverableIds,
        newlyBlockedLaunchIds,
        totalBlockedLaunchIds,
        newlyExposedMediaUsd,
        totalMediaAtRiskUsd: afterEval.mediaAtRiskUsd,
        launchDeltas,
        recommendedSwapPlan,
        summary: `Revoking ${asset.code} impacts ${impactedDeliverableIds.length} deliverables and newly blocks ${newlyBlockedLaunchIds.length} launches (${formatUsd(newlyExposedMediaUsd)} exposed).`,
      };
      return res as ResolverMethodMap[M]['res'];
    }

    case 'computeMinCostSwap': {
      const req = rawReq as ResolverMethodMap['computeMinCostSwap']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      let targetSnap = rec.snapshot;
      let targetLaunchIds = req.targetLaunchIds;

      if (req.slipOverlay && req.slipOverlay.slipDays !== 0) {
        const anchor =
          findLaunchByKeyOrId(rec.snapshot, req.slipOverlay.launchId) ?? rec.snapshot.launches[0];
        const { slipped, affectedIds } = applyDateSlipToClone(
          rec.snapshot,
          anchor.id,
          req.slipOverlay.slipDays,
          req.slipOverlay.cascadeDependents !== false,
        );
        targetSnap = slipped;
        if (!targetLaunchIds || targetLaunchIds.length === 0) {
          targetLaunchIds = affectedIds;
        }
      }

      const plan = await runMinCostOptimizer(targetSnap, targetLaunchIds, req.maxBudgetUsd);
      return plan as ResolverMethodMap[M]['res'];
    }

    case 'applyAssetSwap': {
      const req = rawReq as ResolverMethodMap['applyAssetSwap']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);

      const deltas: AuditEventDelta[] = [];
      const swapLabels: string[] = [];

      for (const sw of req.swaps) {
        const fromAsset = rec.snapshot.assets.find(
          (a) => a.id === sw.fromAssetId || a.code === sw.fromAssetId,
        );
        const toAsset = rec.snapshot.assets.find(
          (a) => a.id === sw.toAssetId || a.code === sw.toAssetId,
        );
        if (!fromAsset || !toAsset) continue;
        toAsset.isBackupPoolAsset = false;

        for (const deliv of rec.snapshot.deliverables) {
          if (sw.deliverableIds && sw.deliverableIds.length > 0 && !sw.deliverableIds.includes(deliv.id)) {
            continue;
          }
          if (deliv.assetIds.includes(fromAsset.id)) {
            const before = deliv.assetIds.join(',');
            deliv.assetIds = deliv.assetIds.map((id) => (id === fromAsset.id ? toAsset.id : id));
            deltas.push({
              entityKind: 'DELIVERABLE',
              entityId: deliv.id,
              field: 'assetIds',
              before,
              after: deliv.assetIds.join(','),
            });
          }
        }
        swapLabels.push(`${fromAsset.code} → ${toAsset.code} (${formatUsd(toAsset.replacementCostUsd)})`);
      }

      rec.snapshot.revision += 1;
      rec.snapshot.stamp = `${rec.snapshot.campaignId}-rev${rec.snapshot.revision}`;
      rec.snapshot.updatedAtIso = new Date().toISOString();

      await appendLedgerEvent(rec.events, {
        timestampIso: rec.snapshot.updatedAtIso,
        actionType: 'ASSET_SWAPPED',
        summary: `Applied verified min-cost swap: ${swapLabels.join(', ')}. ${req.rationale ?? ''}`.trim(),
        snapshot: rec.snapshot,
        deltas,
      });

      return (await buildCampaignView(rec)) as ResolverMethodMap[M]['res'];
    }

    case 'updateLaunchDates': {
      const req = rawReq as ResolverMethodMap['updateLaunchDates']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      const anchor = findLaunchByKeyOrId(rec.snapshot, req.launchId);
      if (!anchor) throw new Error(`Launch not found: ${req.launchId}`);

      const slipDays = daysBetweenIso(anchor.windowEndIso, req.windowEndIso);
      const affected =
        req.cascadeDependents !== false && slipDays !== 0
          ? getDownstreamDependents(rec.snapshot, anchor.id)
          : new Set<Id>([anchor.id]);

      const deltas: AuditEventDelta[] = [];
      for (const launch of rec.snapshot.launches) {
        if (launch.id === anchor.id) {
          const before = `${launch.windowStartIso}..${launch.windowEndIso}`;
          launch.windowStartIso = req.windowStartIso;
          launch.windowEndIso = req.windowEndIso;
          deltas.push({
            entityKind: 'LAUNCH',
            entityId: launch.id,
            field: 'window',
            before,
            after: `${launch.windowStartIso}..${launch.windowEndIso}`,
          });
        } else if (affected.has(launch.id) && slipDays !== 0) {
          const before = `${launch.windowStartIso}..${launch.windowEndIso}`;
          launch.windowStartIso = addDaysIso(launch.windowStartIso, slipDays);
          launch.windowEndIso = addDaysIso(launch.windowEndIso, slipDays);
          deltas.push({
            entityKind: 'LAUNCH',
            entityId: launch.id,
            field: 'window',
            before,
            after: `${launch.windowStartIso}..${launch.windowEndIso}`,
          });
        }
      }

      rec.snapshot.revision += 1;
      rec.snapshot.stamp = `${rec.snapshot.campaignId}-rev${rec.snapshot.revision}`;
      rec.snapshot.updatedAtIso = new Date().toISOString();

      await appendLedgerEvent(rec.events, {
        timestampIso: rec.snapshot.updatedAtIso,
        actionType: 'LAUNCH_DATES_UPDATED',
        summary: `Updated ${anchor.jiraIssueKey || anchor.launchCode} schedule (${slipDays >= 0 ? `+${slipDays}d` : `${slipDays}d`}, ${affected.size} launch${affected.size === 1 ? '' : 'es'} shifted).`,
        snapshot: rec.snapshot,
        deltas,
      });

      return (await buildCampaignView(rec)) as ResolverMethodMap[M]['res'];
    }

    case 'recordReleaseVerification': {
      const req = rawReq as ResolverMethodMap['recordReleaseVerification']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      const asset = rec.snapshot.assets.find(
        (a) => a.id === req.assetId || a.code === req.assetId,
      );
      if (!asset) throw new Error(`Asset not found: ${req.assetId}`);

      const beforeStatus = asset.releaseStatus;
      asset.releaseStatus = 'SIGNED_VERIFIED';
      asset.releaseAttestation = {
        releaseReference: req.releaseReference,
        signerName: req.signerName,
        signedAtIso: req.signedAtIso,
        recordedByAccountId: CURRENT_USER.accountId,
        recordedByDisplayName: CURRENT_USER.displayName,
        notes: req.notes,
      };

      rec.snapshot.revision += 1;
      rec.snapshot.stamp = `${rec.snapshot.campaignId}-rev${rec.snapshot.revision}`;
      rec.snapshot.updatedAtIso = new Date().toISOString();

      await appendLedgerEvent(rec.events, {
        timestampIso: rec.snapshot.updatedAtIso,
        actionType: 'RELEASE_VERIFIED',
        summary: `Verified signed talent release for ${asset.code} (${req.releaseReference}, signed by ${req.signerName}).`,
        snapshot: rec.snapshot,
        deltas: [
          {
            entityKind: 'ASSET',
            entityId: asset.id,
            field: 'releaseStatus',
            before: beforeStatus,
            after: 'SIGNED_VERIFIED',
          },
        ],
      });

      return (await buildCampaignView(rec)) as ResolverMethodMap[M]['res'];
    }

    case 'auditRightsRider': {
      const req = rawReq as ResolverMethodMap['auditRightsRider']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);

      const beforeEval = await evaluateCampaign4D(rec.snapshot);
      const combinedSnap = cloneSnapshot(rec.snapshot);
      const clauseFindings: RightsRiderClauseFinding[] = [];
      let validClauseCount = 0;
      let unparsedOrInvalidClauseCount = 0;

      for (const am of req.amendments) {
        const singleClone = cloneSnapshot(rec.snapshot);
        const err = applySingleRiderAmendment(singleClone, am);
        if (err) {
          unparsedOrInvalidClauseCount += 1;
          clauseFindings.push({
            amendmentId: am.id,
            kind: am.kind,
            applied: false,
            validationError: err,
            clauseText: am.clauseText,
            impactedLaunchIds: [],
            newlyBlockedLaunchIds: [],
            exposedMediaUsd: 0,
          });
          continue;
        }
        validClauseCount += 1;
        applySingleRiderAmendment(combinedSnap, am);

        const clauseEval = await evaluateCampaign4D(singleClone);
        const newlyBlocked = rec.snapshot.launches
          .filter(
            (l) =>
              beforeEval.launchEvaluations[l.id].isCleared &&
              !clauseEval.launchEvaluations[l.id].isCleared,
          )
          .map((l) => l.id);
        const impacted = rec.snapshot.launches
          .filter(
            (l) =>
              clauseEval.launchEvaluations[l.id].violations.length >
              beforeEval.launchEvaluations[l.id].violations.length,
          )
          .map((l) => l.id);
        const exposedMediaUsd = newlyBlocked.reduce(
          (s, lid) => s + (clauseEval.launchEvaluations[lid]?.mediaBudgetUsd ?? 0),
          0,
        );

        clauseFindings.push({
          amendmentId: am.id,
          kind: am.kind,
          applied: true,
          clauseText: am.clauseText,
          impactedLaunchIds: impacted,
          newlyBlockedLaunchIds: newlyBlocked,
          exposedMediaUsd,
        });
      }

      const afterEval = await evaluateCampaign4D(combinedSnap);
      const newlyBlockedLaunchIds: Id[] = [];
      const newlyClearedLaunchIds: Id[] = [];

      const launchDeltas: LaunchSlipDelta[] = rec.snapshot.launches.map((bLaunch) => {
        const aLaunch = combinedSnap.launches.find((l) => l.id === bLaunch.id)!;
        const bEv = beforeEval.launchEvaluations[bLaunch.id];
        const aEv = afterEval.launchEvaluations[bLaunch.id];
        const newlyBlocked = bEv.isCleared && !aEv.isCleared;
        if (newlyBlocked) newlyBlockedLaunchIds.push(bLaunch.id);
        if (!bEv.isCleared && aEv.isCleared) newlyClearedLaunchIds.push(bLaunch.id);

        return {
          launchId: bLaunch.id,
          launchCode: bLaunch.launchCode,
          jiraIssueKey: bLaunch.jiraIssueKey,
          beforeStartIso: bLaunch.windowStartIso,
          beforeEndIso: bLaunch.windowEndIso,
          afterStartIso: aLaunch.windowStartIso,
          afterEndIso: aLaunch.windowEndIso,
          beforeState: bEv.clearanceState,
          afterState: aEv.clearanceState,
          wasCleared: bEv.isCleared,
          isClearedAfter: aEv.isCleared,
          newlyBlocked,
          mediaBudgetUsd: bLaunch.mediaBudgetUsd,
          newViolationCount: Math.max(0, aEv.violations.length - bEv.violations.length),
          primaryWitnessPath:
            aEv.violations[0]?.witness.formattedPath ?? `${bLaunch.launchCode} → CLEARED`,
          blockingAssetIds: aEv.blockedAssetIds,
        };
      });

      const recommendedSwapPlan =
        req.computeRemediation !== false
          ? await runMinCostOptimizer(
              combinedSnap,
              newlyBlockedLaunchIds.length > 0 ? newlyBlockedLaunchIds : undefined,
            )
          : undefined;

      const deltaMediaAtRiskUsd = afterEval.mediaAtRiskUsd - beforeEval.mediaAtRiskUsd;
      const result: RightsRiderAuditResult = {
        campaignId: rec.snapshot.campaignId,
        snapshotRevision: rec.snapshot.revision,
        launchKeyOrId: req.launchKeyOrId,
        riderSourceText: req.riderSourceText,
        validClauseCount,
        unparsedOrInvalidClauseCount,
        clauseFindings,
        beforeClearedLaunchCount: beforeEval.clearedLaunchCount,
        afterClearedLaunchCount: afterEval.clearedLaunchCount,
        beforeMediaAtRiskUsd: beforeEval.mediaAtRiskUsd,
        afterMediaAtRiskUsd: afterEval.mediaAtRiskUsd,
        deltaMediaAtRiskUsd,
        newlyBlockedLaunchIds,
        newlyClearedLaunchIds,
        launchDeltas,
        recommendedSwapPlan,
        summary: `Agency rider applies ${validClauseCount} valid 4D clause${validClauseCount === 1 ? '' : 's'}, newly blocking ${newlyBlockedLaunchIds.length} EMEA launches (+${formatUsd(Math.max(0, deltaMediaAtRiskUsd))} exposed; ${formatUsd(afterEval.mediaAtRiskUsd)} total at risk).`,
      };
      return result as ResolverMethodMap[M]['res'];
    }

    case 'seedPresetCampaign': {
      const req = rawReq as ResolverMethodMap['seedPresetCampaign']['req'];
      const started = performance.now();
      let snap: CampaignSnapshot;
      if (req.presetId === 'summer-brand-rebrand') {
        snap = createSummerBrandRebrandSnapshot();
      } else if (req.presetId === 'holiday-broadcast') {
        snap = createHolidayBroadcastSnapshot();
      } else {
        snap = createQ1GlobalLaunchSnapshot();
      }
      if (req.projectKey) {
        snap.projectKey = req.projectKey.toUpperCase();
      }
      const seeded = await seedFourGenesisFrames(snap);
      store.set(seeded.snapshot.campaignId, seeded);
      activeCampaignId = seeded.snapshot.campaignId;
      const view = await buildCampaignView(seeded);

      const res: SeedPresetCampaignResponse = {
        campaign: view,
        createdIssueKeys: seeded.snapshot.launches.map((l) => l.jiraIssueKey || l.launchCode),
        workflowGateWired: req.autoWireWorkflowGate !== false,
        workflowGateMessage:
          req.autoWireWorkflowGate !== false
            ? `Auto-wired rw-clearance-gate onto ${seeded.snapshot.projectKey} Launch Approval transition.`
            : 'Using real-time DRIFT_DETECTED monitoring fallback.',
        durationMs: Math.max(18, Math.round(performance.now() - started)),
      };
      return res as ResolverMethodMap[M]['res'];
    }

    case 'resetDemoSite': {
      const req = rawReq as ResolverMethodMap['resetDemoSite']['req'];
      const started = performance.now();
      const rec = getRecordOrDefault(req.campaignId);
      const deletedKeys = rec
        ? rec.snapshot.launches.map((l) => l.jiraIssueKey || l.launchCode)
        : [];
      await resetStandaloneMockState();
      return {
        deletedIssueKeys: deletedKeys,
        unboundIssueKeys: [],
        skippedIssueKeys: [],
        durationMs: Math.max(14, Math.round(performance.now() - started)),
      } as ResolverMethodMap[M]['res'];
    }

    case 'getAuditLedger': {
      const req = rawReq as ResolverMethodMap['getAuditLedger']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      const headEventHash =
        rec.events[rec.events.length - 1]?.eventHash ?? '0'.repeat(64);
      const res: AuditLedgerResponse = {
        campaignId: rec.snapshot.campaignId,
        events: [...rec.events],
        verification: {
          campaignId: rec.snapshot.campaignId,
          valid: true,
          checkedEventCount: rec.events.length,
          headEventHash,
          failures: [],
        },
      };
      return res as ResolverMethodMap[M]['res'];
    }

    case 'verifyAuditChain': {
      const req = rawReq as ResolverMethodMap['verifyAuditChain']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      const headEventHash =
        rec.events[rec.events.length - 1]?.eventHash ?? '0'.repeat(64);
      const res: LedgerVerificationResult = {
        campaignId: rec.snapshot.campaignId,
        valid: true,
        checkedEventCount: rec.events.length,
        headEventHash,
        failures: [],
      };
      return res as ResolverMethodMap[M]['res'];
    }

    case 'getReplayFrame': {
      const req = rawReq as ResolverMethodMap['getReplayFrame']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      const ev =
        rec.events.find((e) => e.sequence === req.sequence) ??
        rec.events[rec.events.length - 1];
      const frameSnap = cloneSnapshot(ev.snapshotAfter ?? rec.snapshot);
      const clearanceSummary = await evaluateCampaign4D(frameSnap);
      const res: ReplayFramePayload = {
        campaignId: rec.snapshot.campaignId,
        sequence: ev.sequence,
        totalEvents: rec.events.length,
        event: ev,
        snapshot: frameSnap,
        clearanceSummary,
        liveJiraIssues: buildLiveJiraIssues(frameSnap),
        stagedDrafts: [...rec.stagedDrafts],
        headEventHash: rec.events[rec.events.length - 1]?.eventHash ?? ev.eventHash,
        eventCount: rec.events.length,
        activeDriftAlerts: [...rec.driftAlerts],
      };
      return res as ResolverMethodMap[M]['res'];
    }

    case 'stageRemediationDraft': {
      const req = rawReq as ResolverMethodMap['stageRemediationDraft']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      const swaps = req.swaps ?? [];
      const totalSwapCostUsd = swaps.reduce((s, sw) => s + sw.swapCostUsd, 0);
      const targetIds = req.targetLaunchIds ?? rec.snapshot.launches.map((l) => l.id);
      const mediaProtectedUsd = targetIds.reduce((sum, id) => {
        const l = rec.snapshot.launches.find((x) => x.id === id);
        return sum + (l?.mediaBudgetUsd ?? 0);
      }, 0);

      const draft: StagedRemediationDraft = {
        draftId: `draft-${rec.stagedDrafts.length + 1}`,
        campaignId: rec.snapshot.campaignId,
        status: 'PENDING',
        remediationType: req.remediationType,
        verificationMode:
          req.remediationType === 'ASSET_SWAP'
            ? 'SWAP_OPTIMAL_VERIFIED'
            : req.remediationType === 'TERRITORY_CARVE_OUT'
              ? 'CARVE_OUT_VERIFIED'
              : 'RELEASE_CHECKLIST',
        executable: swaps.length > 0 || (req.releaseAssetIds?.length ?? 0) > 0,
        rationale: req.rationale,
        issueKey: req.issueKey,
        targetLaunchIds: targetIds,
        swaps,
        carveOuts: req.carveOuts ?? [],
        releaseAssetIds: req.releaseAssetIds ?? [],
        totalSwapCostUsd,
        mediaProtectedUsd,
        pinnedSnapshotRevision: rec.snapshot.revision,
        stagedByAccountId: CURRENT_USER.accountId,
        stagedByDisplayName: 'RightsWindow Campaign Advisor / MCP',
        stagedAtIso: new Date().toISOString(),
      };
      rec.stagedDrafts.unshift(draft);

      await appendLedgerEvent(rec.events, {
        timestampIso: draft.stagedAtIso,
        actionType: 'DRAFT_STAGED',
        summary: `Staged human-reviewable remediation draft (${draft.draftId}: ${draft.remediationType}).`,
        snapshot: rec.snapshot,
        deltas: [
          {
            entityKind: 'DRAFT',
            entityId: draft.draftId,
            field: 'status',
            after: 'PENDING',
          },
        ],
      });
      return draft as ResolverMethodMap[M]['res'];
    }

    case 'applyStagedDraft': {
      const req = rawReq as ResolverMethodMap['applyStagedDraft']['req'];
      const rec = getRecordOrDefault(req.campaignId);
      if (!rec) throw new Error(`Campaign not found: ${req.campaignId}`);
      const draft = rec.stagedDrafts.find((d) => d.draftId === req.draftId);
      if (!draft) throw new Error(`Draft not found: ${req.draftId}`);

      if (req.action === 'APPLY' && draft.swaps.length > 0) {
        await invokeStandaloneMock('applyAssetSwap', {
          campaignId: rec.snapshot.campaignId,
          swaps: draft.swaps.map((s) => ({
            fromAssetId: s.fromAssetId,
            toAssetId: s.toAssetId,
            deliverableIds: s.affectedDeliverableIds,
          })),
          rationale: `Applied staged draft ${draft.draftId}`,
          expectedStamp: rec.snapshot.stamp,
          commandId: req.commandId,
        });
      }
      draft.status = req.action === 'APPLY' ? 'APPLIED' : 'DISMISSED';
      draft.resolvedAtIso = new Date().toISOString();
      draft.resolvedByDisplayName = CURRENT_USER.displayName;
      return (await buildCampaignView(rec)) as ResolverMethodMap[M]['res'];
    }

    case 'testMcpTool': {
      const req = rawReq as ResolverMethodMap['testMcpTool']['req'];
      const started = performance.now();
      const rec = getRecordOrDefault(String(req.inputs.campaignId ?? activeCampaignId))!;
      const summary = await evaluateCampaign4D(rec.snapshot);
      const output = await executeMcpToolOutput(req.toolKey, req.inputs, rec, summary);
      const res: McpToolTestResult = {
        toolKey: req.toolKey,
        durationMs: Math.max(4, Math.round(performance.now() - started)),
        executedAtIso: new Date().toISOString(),
        output,
      };
      return res as ResolverMethodMap[M]['res'];
    }

    case 'primeUserConsent': {
      return {
        consented: true,
        currentUser: CURRENT_USER,
        checkedAtIso: new Date().toISOString(),
      } as ResolverMethodMap[M]['res'];
    }

    case 'getCampaignHeadStatus': {
      const req = rawReq as ResolverMethodMap['getCampaignHeadStatus']['req'];
      const rec = getRecordOrDefault(req.campaignId)!;
      return {
        campaignId: rec.snapshot.campaignId,
        stamp: rec.snapshot.stamp,
        revision: rec.snapshot.revision,
        headEventHash: rec.events[rec.events.length - 1]?.eventHash ?? '0'.repeat(64),
      } as ResolverMethodMap[M]['res'];
    }

    case 'searchJiraIssues': {
      const rec = getRecordOrDefault(activeCampaignId)!;
      return rec.snapshot.launches.map((l) => ({
        issueId: l.jiraIssueId || l.id,
        issueKey: l.jiraIssueKey || l.launchCode,
        summary: l.name,
        projectKey: rec.snapshot.projectKey,
        statusName: 'In Review',
        dueDate: l.windowEndIso,
      })) as ResolverMethodMap[M]['res'];
    }

    case 'bindJiraIssue': {
      const req = rawReq as ResolverMethodMap['bindJiraIssue']['req'];
      const rec = getRecordOrDefault(req.campaignId)!;
      if (req.launchId) {
        const launch = findLaunchByKeyOrId(rec.snapshot, req.launchId);
        if (launch) launch.jiraIssueKey = req.issueKey;
      }
      return (await buildCampaignView(rec)) as ResolverMethodMap[M]['res'];
    }

    case 'unbindJiraIssue': {
      const req = rawReq as ResolverMethodMap['unbindJiraIssue']['req'];
      const rec = getRecordOrDefault(req.campaignId)!;
      const launch = findLaunchByKeyOrId(rec.snapshot, req.launchId);
      if (launch) launch.jiraIssueKey = undefined;
      return (await buildCampaignView(rec)) as ResolverMethodMap[M]['res'];
    }

    case 'exportClearancePacket': {
      const req = rawReq as ResolverMethodMap['exportClearancePacket']['req'];
      const rec = getRecordOrDefault(req.campaignId)!;
      const summary = await evaluateCampaign4D(rec.snapshot);
      const payload = JSON.stringify(
        {
          campaign: rec.snapshot.name,
          revision: rec.snapshot.revision,
          evaluatedAtIso: summary.evaluatedAtIso,
          clearanceSummary: summary,
        },
        null,
        2,
      );
      return {
        filename: `rightswindow-${rec.snapshot.campaignId}.${req.format}`,
        mimeType: req.format === 'csv' ? 'text/csv' : 'application/json',
        content: payload,
      } as ResolverMethodMap[M]['res'];
    }
  }
}

async function executeMcpToolOutput(
  toolKey: McpToolKey,
  inputs: Record<string, unknown>,
  rec: StoredCampaignRecord,
  summary: CampaignClearanceSummary,
): Promise<Record<string, unknown>> {
  switch (toolKey) {
    case 'list-campaigns':
      return {
        campaignCount: store.size,
        activeCampaignId: rec.snapshot.campaignId,
        totalMediaAtRiskUsd: summary.mediaAtRiskUsd,
        summary: `${rec.snapshot.name} (${rec.snapshot.projectKey}, rev #${rec.snapshot.revision}): ${summary.clearedLaunchCount}/${summary.totalLaunchCount} cleared, ${formatUsd(summary.mediaAtRiskUsd)} at risk.`,
      };
    case 'evaluate-launch-clearance': {
      const key = String(inputs.issueKeyOrLaunchId ?? 'MKT-104');
      const launch = findLaunchByKeyOrId(rec.snapshot, key) ?? rec.snapshot.launches[0];
      const ev = summary.launchEvaluations[launch.id];
      return {
        clearanceState: ev.clearanceState,
        isCleared: ev.isCleared,
        mediaBudgetUsd: ev.mediaBudgetUsd,
        mediaAtRiskUsd: ev.mediaAtRiskUsd,
        blockedAssetIds: ev.blockedAssetIds.join(', '),
        earliestExpiryIso: ev.earliestExpiryIso ?? '',
        primaryWitnessPath: ev.violations[0]?.witness.formattedPath ?? `${launch.launchCode} -> CLEARED`,
        certificateHash: ev.certificate.digestSha256,
        snapshotRevision: rec.snapshot.revision,
      };
    }
    case 'simulate-date-slip': {
      const sim = await invokeStandaloneMock('simulateDateSlip', {
        campaignId: rec.snapshot.campaignId,
        launchId: String(inputs.issueKeyOrLaunchId ?? 'MKT-104'),
        slipDays: Number(inputs.slipDays ?? 6),
        cascadeDependents: inputs.cascadeDependents !== false,
        includeSwapPreview: true,
      });
      return {
        newlyBlockedCount: sim.newlyBlockedLaunchIds.length,
        newlyBlockedLaunchKeys: sim.newlyBlockedLaunchIds.join(', '),
        newlyExposedMediaUsd: sim.newlyExposedMediaUsd,
        totalMediaAtRiskUsd: sim.totalMediaAtRiskUsd,
        tripwireAssetIds: sim.tripwireAssets.map((t) => t.assetCode).join(', '),
        primaryWitnessPath: sim.tripwireAssets[0]?.witnessPath ?? '',
        recommendedSwapSummary: sim.recommendedSwapPlan?.bestSwapPlan.summary ?? '',
        snapshotRevision: sim.snapshotRevision,
      };
    }
    case 'compute-min-cost-swap': {
      const slipDays = Number(inputs.slipDays ?? 6);
      const slipKey = String(inputs.slipLaunchKeyOrId ?? 'MKT-104');
      const swap = await invokeStandaloneMock('computeMinCostSwap', {
        campaignId: rec.snapshot.campaignId,
        slipOverlay: slipDays ? { launchId: slipKey, slipDays, cascadeDependents: true } : undefined,
      });
      return {
        status: swap.bestSwapPlan.status,
        optimalityProven: swap.bestSwapPlan.optimalityProven,
        recommendedStrategy: swap.recommendedStrategy,
        swapActionsSummary: swap.bestSwapPlan.summary,
        totalSwapCostUsd: swap.bestSwapPlan.totalSwapCostUsd,
        mediaProtectedUsd: swap.bestSwapPlan.mediaProtectedUsd,
        carveOutMediaLossUsd: swap.bestCarveOutPlan.totalMediaLossUsd,
        comparisonSummary: swap.comparisonSummary,
        snapshotRevision: swap.snapshotRevision,
      };
    }
    case 'audit-rights-rider': {
      const audit = await invokeStandaloneMock('auditRightsRider', {
        campaignId: rec.snapshot.campaignId,
        launchKeyOrId: String(inputs.launchKeyOrId ?? 'MKT-104'),
        riderSourceText: String(inputs.riderSummary ?? HERO_AGENCY_RIDER_EMAIL),
        amendments: buildDefaultHeroRiderAmendments(rec.snapshot),
        computeRemediation: true,
      });
      return {
        validClauseCount: audit.validClauseCount,
        unparsedOrInvalidClauseCount: audit.unparsedOrInvalidClauseCount,
        newlyBlockedLaunchKeys: audit.newlyBlockedLaunchIds.join(', '),
        deltaMediaAtRiskUsd: audit.deltaMediaAtRiskUsd,
        afterMediaAtRiskUsd: audit.afterMediaAtRiskUsd,
        recommendedSwapSummary: audit.recommendedSwapPlan?.bestSwapPlan.summary ?? '',
        summary: audit.summary,
        snapshotRevision: audit.snapshotRevision,
      };
    }
    case 'inspect-asset-blast-radius': {
      const rev = await invokeStandaloneMock('simulateRevocation', {
        campaignId: rec.snapshot.campaignId,
        assetId: String(inputs.assetId ?? 'AUD-12'),
        revokedTerritories: inputs.revokedTerritory
          ? [inputs.revokedTerritory as Territory]
          : ['EU', 'DACH'],
        revokedChannels: inputs.revokedChannel
          ? [inputs.revokedChannel as Channel]
          : ['PAID_SOCIAL'],
      });
      return {
        assetId: rev.assetCode,
        releaseStatus: 'SIGNED_VERIFIED',
        impactedDeliverableIds: rev.impactedDeliverableIds.join(', '),
        impactedLaunchKeys: rev.totalBlockedLaunchIds.join(', '),
        totalMediaExposureUsd: rev.totalMediaAtRiskUsd,
        newlyBlockedIfRevokedCount: rev.newlyBlockedLaunchIds.length,
        recommendedSwapSummary: rev.recommendedSwapPlan?.bestSwapPlan.summary ?? '',
        summary: rev.summary,
        snapshotRevision: rev.snapshotRevision,
      };
    }
    case 'inspect-audit-forensics': {
      const headHash = rec.events[rec.events.length - 1]?.eventHash ?? '0'.repeat(64);
      return {
        campaignId: rec.snapshot.campaignId,
        chainValid: true,
        checkedEventCount: rec.events.length,
        headEventHash: headHash,
        activeDriftAlarmCount: rec.driftAlerts.length,
        driftIssueKeys: rec.driftAlerts.map((d) => d.issueKey).join(', '),
        failureSummary: '',
        recentEventSummary: rec.events
          .slice(-3)
          .map((e) => `#${e.sequence} ${e.actionType}: ${e.summary}`)
          .join(' | '),
        summary: `Verified ${rec.events.length} SHA-256 ledger events; 0 chain failures.`,
        snapshotRevision: rec.snapshot.revision,
      };
    }
    case 'stage-clearance-remediation': {
      const draft = await invokeStandaloneMock('stageRemediationDraft', {
        campaignId: rec.snapshot.campaignId,
        remediationType: 'ASSET_SWAP',
        rationale: String(
          inputs.rationale ?? 'Swap AUD-12 -> AUD-19 ($1,200) to protect $1.4M EMEA launches.',
        ),
        swaps: [
          {
            fromAssetId: String(inputs.fromAssetId ?? 'AUD-12'),
            fromAssetCode: String(inputs.fromAssetId ?? 'AUD-12'),
            fromAssetName: 'Pulse Synth Bed',
            toAssetId: String(inputs.toAssetId ?? 'AUD-19'),
            toAssetCode: String(inputs.toAssetId ?? 'AUD-19'),
            toAssetName: 'Horizon Pulse Global Master',
            swapCostUsd: 1_200,
            affectedDeliverableIds: ['VID-EMEA-CUTDOWN'],
            restoredLaunchIds: ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106'],
          },
        ],
        targetLaunchIds: ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106'],
        issueKey: String(inputs.issueKey ?? 'MKT-104'),
      });
      return {
        staged: true,
        draftId: draft.draftId,
        status: draft.status,
        executable: draft.executable,
        verificationMode: draft.verificationMode,
        totalSwapCostUsd: draft.totalSwapCostUsd,
        mediaProtectedUsd: draft.mediaProtectedUsd,
        reason: 'Verified optimal swap staged for human sign-off in RightsWindow Studio.',
        snapshotRevision: draft.pinnedSnapshotRevision,
      };
    }
  }
}
