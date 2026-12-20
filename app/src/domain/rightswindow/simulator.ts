/**
 * RightsWindow — Solver 2: Counterfactual Slip-Date & License-Revocation Blast-Radius Simulator
 *
 * Pure TypeScript — ZERO Forge or Node-only imports.
 */

import { evaluateCampaignClearance } from './clearance';
import {
  applyDateSlipToSnapshot,
  cloneCampaignSnapshot,
  computeMinCostSwap,
} from './optimizer';
import {
  addDaysToIsoDate,
  compareIsoDates,
  isValidIsoDate,
} from './territories';
import type {
  AtomicRightsAsset,
  CampaignSnapshot,
  Channel,
  DateSlipInput,
  Id,
  IsoDate,
  LaunchClearanceEvaluation,
  LaunchSlipDelta,
  RevocationInput,
  RevocationSimulationResult,
  RightsGrant,
  RightsViolationKind,
  SlipSimulationResult,
  Territory,
  TripwireAssetHit,
} from './types';

export { applyDateSlipToSnapshot } from './optimizer';

const VIOLATION_PRIORITY: readonly RightsViolationKind[] = [
  'LICENSE_REVOKED',
  'UNKNOWN_MISSING_RELEASE',
  'EXCLUSIVITY_CLASH',
  'WINDOW_EXPIRED',
  'WINDOW_NOT_YET_ACTIVE',
  'TERRITORY_UNCOVERED',
  'CHANNEL_UNCOVERED',
];

function pickPrimaryViolationKind(kinds: readonly RightsViolationKind[]): RightsViolationKind {
  for (const kind of VIOLATION_PRIORITY) {
    if (kinds.includes(kind)) return kind;
  }
  return kinds[0] ?? 'WINDOW_EXPIRED';
}

function dedupe<T>(items: readonly T[]): T[] {
  return Array.from(new Set(items));
}

/**
 * Pure 4D grant set-difference helper used by both `simulateRevocation` and Solver 4 (`riderAudit`).
 *
 * Computes exact `(G.territories x G.channels) \ (revokedTerritories x revokedChannels)`
 * starting on `effectiveFromIso` (or across the entire grant if omitted):
 * - Pre-cutoff interval `[validFrom, min(validUntil, effectiveFrom - 1d)]` retains original rights.
 * - Post-cutoff interval splits cleanly into `(T \ R_T) x C` and `T x (C \ R_C)` so neither
 *   unrelated territories nor unrelated channels are over-revoked.
 */
export function applyGrantRevocation(
  grants: readonly RightsGrant[],
  revokedTerritories?: readonly Territory[],
  revokedChannels?: readonly Channel[],
  effectiveFromIso?: IsoDate,
): RightsGrant[] {
  const hasTerr = (revokedTerritories?.length ?? 0) > 0;
  const hasChan = (revokedChannels?.length ?? 0) > 0;
  const hasCutoff = effectiveFromIso !== undefined && isValidIsoDate(effectiveFromIso);

  if (!hasTerr && !hasChan && !hasCutoff) {
    return grants.map((g) => ({
      ...g,
      territories: [...g.territories],
      excludedTerritories: g.excludedTerritories ? [...g.excludedTerritories] : undefined,
      channels: [...g.channels],
      excludedChannels: g.excludedChannels ? [...g.excludedChannels] : undefined,
    }));
  }

  const nextGrants: RightsGrant[] = [];

  for (const g of grants) {
    if (!isValidIsoDate(g.validFromIso) || !isValidIsoDate(g.validUntilIso)) {
      continue;
    }

    // Determine pre-cutoff (untouched) and post-cutoff (affected) intervals
    let postFromIso = g.validFromIso;
    if (hasCutoff && effectiveFromIso) {
      // Entire grant ends before revocation takes effect -> keep intact
      if (compareIsoDates(g.validUntilIso, effectiveFromIso) < 0) {
        nextGrants.push({
          ...g,
          territories: [...g.territories],
          excludedTerritories: g.excludedTerritories ? [...g.excludedTerritories] : undefined,
          channels: [...g.channels],
          excludedChannels: g.excludedChannels ? [...g.excludedChannels] : undefined,
        });
        continue;
      }

      // Preserve pre-cutoff segment [validFromIso, effectiveFromIso - 1d]
      if (compareIsoDates(g.validFromIso, effectiveFromIso) < 0) {
        const preUntilIso = addDaysToIsoDate(effectiveFromIso, -1);
        nextGrants.push({
          ...g,
          id: `${g.id}:pre`,
          territories: [...g.territories],
          excludedTerritories: g.excludedTerritories ? [...g.excludedTerritories] : undefined,
          channels: [...g.channels],
          excludedChannels: g.excludedChannels ? [...g.excludedChannels] : undefined,
          validUntilIso: preUntilIso,
        });
        postFromIso = effectiveFromIso;
      }
    }

    // If only effectiveFromIso was specified (no narrower territory/channel scope),
    // the post-cutoff portion is completely revoked.
    if (!hasTerr && !hasChan) {
      continue;
    }

    if (hasTerr && !hasChan && revokedTerritories) {
      nextGrants.push({
        ...g,
        id: hasCutoff ? `${g.id}:post-t` : g.id,
        territories: [...g.territories],
        excludedTerritories: dedupe([...(g.excludedTerritories ?? []), ...revokedTerritories]),
        channels: [...g.channels],
        excludedChannels: g.excludedChannels ? [...g.excludedChannels] : undefined,
        validFromIso: postFromIso,
      });
    } else if (!hasTerr && hasChan && revokedChannels) {
      nextGrants.push({
        ...g,
        id: hasCutoff ? `${g.id}:post-c` : g.id,
        territories: [...g.territories],
        excludedTerritories: g.excludedTerritories ? [...g.excludedTerritories] : undefined,
        channels: [...g.channels],
        excludedChannels: dedupe([...(g.excludedChannels ?? []), ...revokedChannels]),
        validFromIso: postFromIso,
      });
    } else if (hasTerr && hasChan && revokedTerritories && revokedChannels) {
      // Exact 2D set difference: (T x C) \ (R_T x R_C) = ((T \ R_T) x C) U (T x (C \ R_C))
      nextGrants.push({
        ...g,
        id: `${g.id}:rem-t`,
        territories: [...g.territories],
        excludedTerritories: dedupe([...(g.excludedTerritories ?? []), ...revokedTerritories]),
        channels: [...g.channels],
        excludedChannels: g.excludedChannels ? [...g.excludedChannels] : undefined,
        validFromIso: postFromIso,
      });
      nextGrants.push({
        ...g,
        id: `${g.id}:rem-c`,
        territories: [...g.territories],
        excludedTerritories: g.excludedTerritories ? [...g.excludedTerritories] : undefined,
        channels: [...g.channels],
        excludedChannels: dedupe([...(g.excludedChannels ?? []), ...revokedChannels]),
        validFromIso: postFromIso,
      });
    }
  }

  return nextGrants;
}

function buildLaunchDelta(
  beforeLaunch: { windowStartIso: IsoDate; windowEndIso: IsoDate; mediaBudgetUsd: number },
  afterLaunch: {
    id: Id;
    launchCode: string;
    jiraIssueKey?: string;
    windowStartIso: IsoDate;
    windowEndIso: IsoDate;
    mediaBudgetUsd: number;
  },
  beforeEv: LaunchClearanceEvaluation,
  afterEv: LaunchClearanceEvaluation,
  cascadedFromLaunchId?: Id,
): LaunchSlipDelta {
  const beforeViolIds = new Set(beforeEv.violations.map((v) => v.id));
  const newViolations = afterEv.violations.filter((v) => !beforeViolIds.has(v.id));
  const primaryWitnessPath =
    newViolations[0]?.witness.formattedPath ??
    afterEv.violations[0]?.witness.formattedPath ??
    '';

  return {
    launchId: afterLaunch.id,
    launchCode: afterLaunch.launchCode,
    jiraIssueKey: afterLaunch.jiraIssueKey,
    beforeStartIso: beforeLaunch.windowStartIso,
    beforeEndIso: beforeLaunch.windowEndIso,
    afterStartIso: afterLaunch.windowStartIso,
    afterEndIso: afterLaunch.windowEndIso,
    cascadedFromLaunchId,
    beforeState: beforeEv.clearanceState,
    afterState: afterEv.clearanceState,
    wasCleared: beforeEv.isCleared,
    isClearedAfter: afterEv.isCleared,
    newlyBlocked: beforeEv.isCleared && !afterEv.isCleared,
    mediaBudgetUsd: afterLaunch.mediaBudgetUsd,
    newViolationCount: newViolations.length,
    primaryWitnessPath,
    blockingAssetIds: [...afterEv.blockedAssetIds],
  };
}

/**
 * Simulates shifting `input.launchId` by `input.slipDays`, cascading downstream launches along
 * `dependsOnLaunchIds` when `cascadeDependents` is true (default), detecting rights tripwires,
 * and optionally computing the optimal Solver 3 replacement swap plan.
 */
export function simulateDateSlip(
  snapshot: CampaignSnapshot,
  input: DateSlipInput,
): SlipSimulationResult {
  const cascadeDependents = input.cascadeDependents ?? true;
  const includeSwapPreview = input.includeSwapPreview ?? true;

  const anchor = snapshot.launches.find((l) => l.id === input.launchId);
  if (!anchor) {
    throw new Error(`Launch "${input.launchId}" not found in campaign "${snapshot.campaignId}"`);
  }

  const beforeSummary = evaluateCampaignClearance(snapshot);
  const slipped = applyDateSlipToSnapshot(
    snapshot,
    input.launchId,
    input.slipDays,
    cascadeDependents,
  );
  const afterSummary = evaluateCampaignClearance(slipped.snapshot);

  const affectedSet = new Set(slipped.affectedLaunchIds);
  const beforeLaunchesById = new Map(snapshot.launches.map((l) => [l.id, l]));
  const assetsById = new Map<Id, AtomicRightsAsset>(snapshot.assets.map((a) => [a.id, a]));

  const newlyBlockedLaunchIds: Id[] = [];
  const alreadyBlockedLaunchIds: Id[] = [];
  const stillClearedLaunchIds: Id[] = [];
  const launchDeltas: LaunchSlipDelta[] = [];

  for (const afterLaunch of slipped.snapshot.launches) {
    const beforeLaunch = beforeLaunchesById.get(afterLaunch.id)!;
    const beforeEv = beforeSummary.launchEvaluations[afterLaunch.id];
    const afterEv = afterSummary.launchEvaluations[afterLaunch.id];

    if (beforeEv.isCleared && !afterEv.isCleared) {
      newlyBlockedLaunchIds.push(afterLaunch.id);
    } else if (!beforeEv.isCleared && !afterEv.isCleared) {
      alreadyBlockedLaunchIds.push(afterLaunch.id);
    } else if (afterEv.isCleared) {
      stillClearedLaunchIds.push(afterLaunch.id);
    }

    if (
      affectedSet.has(afterLaunch.id) ||
      beforeEv.clearanceState !== afterEv.clearanceState
    ) {
      launchDeltas.push(
        buildLaunchDelta(
          beforeLaunch,
          afterLaunch,
          beforeEv,
          afterEv,
          slipped.cascadedFromByLaunchId[afterLaunch.id],
        ),
      );
    }
  }

  const newlyExposedMediaUsd = newlyBlockedLaunchIds.reduce(
    (sum, id) => sum + (beforeLaunchesById.get(id)?.mediaBudgetUsd ?? 0),
    0,
  );

  // Aggregate tripwire assets causing newly blocked launches
  const tripwireMap = new Map<
    Id,
    {
      launchIds: Set<Id>;
      launchCodes: string[];
      kinds: RightsViolationKind[];
      expiryIso: IsoDate | null;
      anchorWitnessPath?: string;
      firstWitnessPath?: string;
    }
  >();

  for (const launchId of newlyBlockedLaunchIds) {
    const beforeEv = beforeSummary.launchEvaluations[launchId];
    const afterEv = afterSummary.launchEvaluations[launchId];
    const beforeViolIds = new Set(beforeEv.violations.map((v) => v.id));
    const newViols = afterEv.violations.filter((v) => !beforeViolIds.has(v.id));
    const violsToInspect = newViols.length > 0 ? newViols : afterEv.violations;

    for (const v of violsToInspect) {
      let entry = tripwireMap.get(v.assetId);
      if (!entry) {
        entry = {
          launchIds: new Set<Id>(),
          launchCodes: [],
          kinds: [],
          expiryIso: null,
        };
        tripwireMap.set(v.assetId, entry);
      }
      if (!entry.launchIds.has(launchId)) {
        entry.launchIds.add(launchId);
        entry.launchCodes.push(afterEv.launchCode);
      }
      entry.kinds.push(v.kind);
      if (v.grantValidUntilIso) {
        if (
          entry.expiryIso === null ||
          compareIsoDates(v.grantValidUntilIso, entry.expiryIso) < 0
        ) {
          entry.expiryIso = v.grantValidUntilIso;
        }
      }
      if (!entry.firstWitnessPath) {
        entry.firstWitnessPath = v.witness.formattedPath;
      }
      if (launchId === anchor.id && !entry.anchorWitnessPath) {
        entry.anchorWitnessPath = v.witness.formattedPath;
      }
    }
  }

  const tripwireAssets: TripwireAssetHit[] = Array.from(tripwireMap.entries()).map(
    ([assetId, data]) => {
      const asset = assetsById.get(assetId);
      const triggeredLaunchIds = Array.from(data.launchIds);
      const exposedMediaUsd = triggeredLaunchIds.reduce(
        (sum, id) => sum + (beforeLaunchesById.get(id)?.mediaBudgetUsd ?? 0),
        0,
      );
      return {
        assetId,
        assetCode: asset?.code ?? assetId,
        assetName: asset?.name ?? assetId,
        expiryIso: data.expiryIso,
        triggeredLaunchIds,
        triggeredLaunchCodes: data.launchCodes,
        exposedMediaUsd,
        primaryViolationKind: pickPrimaryViolationKind(data.kinds),
        witnessPath: data.anchorWitnessPath ?? data.firstWitnessPath ?? '',
      };
    },
  );

  tripwireAssets.sort(
    (a, b) => b.exposedMediaUsd - a.exposedMediaUsd || (a.assetId < b.assetId ? -1 : 1),
  );

  const recommendedSwapPlan =
    includeSwapPreview && newlyBlockedLaunchIds.length > 0
      ? computeMinCostSwap(slipped.snapshot, {
          targetLaunchIds: newlyBlockedLaunchIds,
          allowCarveOut: true,
        })
      : undefined;

  const sign = input.slipDays >= 0 ? '+' : '';
  const anchorDisplayKey = anchor.jiraIssueKey || anchor.launchCode;
  const summary =
    newlyBlockedLaunchIds.length === 0
      ? `Slipping ${anchorDisplayKey} by ${sign}${input.slipDays}d affects ${slipped.affectedLaunchIds.length} launch(es) with 0 newly triggered rights tripwires.`
      : `Slipping ${anchorDisplayKey} by ${sign}${input.slipDays}d cascades across ${slipped.affectedLaunchIds.length} launch(es), snapping ${tripwireAssets.map((t) => `${t.assetCode}${t.expiryIso ? ` (exp ${t.expiryIso})` : ''}`).join(', ')} and newly exposing $${newlyExposedMediaUsd.toLocaleString('en-US')} across ${newlyBlockedLaunchIds.length} launch(es).`;

  return {
    campaignId: snapshot.campaignId,
    snapshotRevision: snapshot.revision,
    anchorLaunchId: anchor.id,
    anchorLaunchCode: anchor.launchCode,
    slipDays: input.slipDays,
    cascadeDependents,
    affectedLaunchIds: slipped.affectedLaunchIds,
    newlyBlockedLaunchIds,
    alreadyBlockedLaunchIds,
    stillClearedLaunchIds,
    totalMediaAtRiskUsd: afterSummary.mediaAtRiskUsd,
    newlyExposedMediaUsd,
    tripwireAssets,
    launchDeltas,
    recommendedSwapPlan,
    summary,
  };
}

/**
 * Simulates a full or scoped (territory/channel/date/exclusivity) license revocation
 * on an atomic asset and returns the campaign-wide blast radius and optional Solver 3 swap plan.
 */
export function simulateRevocation(
  snapshot: CampaignSnapshot,
  input: RevocationInput,
): RevocationSimulationResult {
  const includeSwapPreview = input.includeSwapPreview ?? true;
  const targetAsset = snapshot.assets.find((a) => a.id === input.assetId);
  if (!targetAsset) {
    throw new Error(`Asset "${input.assetId}" not found in campaign "${snapshot.campaignId}"`);
  }

  const beforeSummary = evaluateCampaignClearance(snapshot);
  const mutated = cloneCampaignSnapshot(snapshot);
  const asset = mutated.assets.find((a) => a.id === input.assetId)!;

  const hasScopedParams =
    (input.revokedTerritories?.length ?? 0) > 0 ||
    (input.revokedChannels?.length ?? 0) > 0 ||
    input.effectiveFromIso !== undefined ||
    input.addedExclusivity !== undefined;

  const isFullRevocation = input.revokeEntireAsset === true || !hasScopedParams;

  const descParts: string[] = [];
  if (isFullRevocation) {
    asset.releaseStatus = 'REVOKED';
    descParts.push(`Full license revocation of ${asset.code}`);
  } else {
    if (
      (input.revokedTerritories?.length ?? 0) > 0 ||
      (input.revokedChannels?.length ?? 0) > 0 ||
      input.effectiveFromIso !== undefined
    ) {
      asset.grants = applyGrantRevocation(
        asset.grants,
        input.revokedTerritories,
        input.revokedChannels,
        input.effectiveFromIso,
      );
      const tPart = input.revokedTerritories?.length
        ? `territories [${input.revokedTerritories.join(', ')}]`
        : 'all territories';
      const cPart = input.revokedChannels?.length
        ? `channels [${input.revokedChannels.join(', ')}]`
        : 'all channels';
      const dPart = input.effectiveFromIso ? ` effective ${input.effectiveFromIso}` : '';
      descParts.push(`Revoked ${asset.code} in ${tPart} / ${cPart}${dPart}`);
    }
    if (input.addedExclusivity) {
      asset.exclusivityRestrictions.push({
        ...input.addedExclusivity,
        territories: [...input.addedExclusivity.territories],
        channels: [...input.addedExclusivity.channels],
      });
      descParts.push(
        `Added ${input.addedExclusivity.category} exclusivity (${input.addedExclusivity.competitorName})`,
      );
    }
  }

  const afterSummary = evaluateCampaignClearance(mutated);
  const usage = beforeSummary.assetUsageIndex[asset.id];
  const impactedDeliverableIds = usage ? [...usage.deliverableIds] : [];
  const referencingLaunchIds = new Set(usage ? usage.launchIds : []);

  const newlyBlockedLaunchIds: Id[] = [];
  const totalBlockedLaunchIds: Id[] = [];
  const launchDeltas: LaunchSlipDelta[] = [];

  for (const launch of mutated.launches) {
    const beforeEv = beforeSummary.launchEvaluations[launch.id];
    const afterEv = afterSummary.launchEvaluations[launch.id];

    if (!afterEv.isCleared) {
      totalBlockedLaunchIds.push(launch.id);
    }
    if (beforeEv.isCleared && !afterEv.isCleared) {
      newlyBlockedLaunchIds.push(launch.id);
    }

    if (
      referencingLaunchIds.has(launch.id) ||
      beforeEv.clearanceState !== afterEv.clearanceState
    ) {
      launchDeltas.push(buildLaunchDelta(launch, launch, beforeEv, afterEv));
    }
  }

  const launchesById = new Map(mutated.launches.map((l) => [l.id, l]));
  const newlyExposedMediaUsd = newlyBlockedLaunchIds.reduce(
    (sum, id) => sum + (launchesById.get(id)?.mediaBudgetUsd ?? 0),
    0,
  );

  const swapTargets =
    newlyBlockedLaunchIds.length > 0
      ? newlyBlockedLaunchIds
      : afterSummary.assetUsageIndex[asset.id]?.blockedLaunchIds ?? [];

  const recommendedSwapPlan =
    includeSwapPreview && swapTargets.length > 0
      ? computeMinCostSwap(mutated, {
          targetLaunchIds: swapTargets,
          allowCarveOut: true,
        })
      : undefined;

  const revocationDescription = descParts.join('; ');
  const summary =
    `${revocationDescription}: impacts ${impactedDeliverableIds.length} deliverable(s), ` +
    `newly blocks ${newlyBlockedLaunchIds.length} launch(es) ($${newlyExposedMediaUsd.toLocaleString('en-US')} newly exposed; ` +
    `$${afterSummary.mediaAtRiskUsd.toLocaleString('en-US')} total campaign spend at risk).`;

  return {
    campaignId: snapshot.campaignId,
    snapshotRevision: snapshot.revision,
    assetId: asset.id,
    assetCode: asset.code,
    assetName: asset.name,
    revocationDescription,
    impactedDeliverableIds,
    newlyBlockedLaunchIds,
    totalBlockedLaunchIds,
    newlyExposedMediaUsd,
    totalMediaAtRiskUsd: afterSummary.mediaAtRiskUsd,
    launchDeltas,
    recommendedSwapPlan,
    summary,
  };
}
