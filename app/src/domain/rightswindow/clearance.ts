/**
 * RightsWindow — Solver 1: 4D Containment, Interval & Exclusivity Proof Solver
 *
 * Pure TypeScript — ZERO Forge or Node-only imports.
 * Cycle-safe Launch -> CompositeDeliverable -> AtomicRightsAsset traversal,
 * fail-closed release checks, 4D containment, browser-verifiable SHA-256
 * ClearanceCertificate generation & verification, and WorkflowGateProjection.
 */

import { canonicalJson, sha256HexSync } from './pureHash';
import {
  dateIntervalsOverlap,
  diffDaysIso,
  evaluateIntervalUnionCoverage,
  grantCoversChannel,
  grantCoversTerritory,
  isoDateEndOfDayMs,
  isValidIsoDate,
  territoriesOverlap,
} from './territories';
import type {
  AssetUsageRecord,
  AtomicRightsAsset,
  CampaignClearanceSummary,
  CampaignLaunch,
  CampaignSnapshot,
  Channel,
  ClearanceCertificate,
  ClearanceState,
  CompositeDeliverable,
  Id,
  IsoDate,
  IsoTimestamp,
  LaunchClearanceEvaluation,
  MatrixCellStatus,
  RightsViolation,
  RightsViolationKind,
  RightsWitnessPath,
  Territory,
  WorkflowGateProjection,
} from './types';

/** Threshold in calendar days at or below which a cleared license is flagged EXPIRING_SOON. */
export const EXPIRING_SOON_HEADROOM_DAYS = 5;

export interface EvaluateClearanceOptions {
  /** Override evaluation timestamp (defaults deterministically to `snapshot.updatedAtIso`). */
  evaluatedAtIso?: IsoTimestamp;
}

export interface LaunchAssetBinding {
  assetId: Id;
  deliverableId: Id;
  deliverableChain: Id[];
  asset?: AtomicRightsAsset;
}

export interface LaunchGraphTraversal {
  referencedDeliverableIds: Id[];
  assetBindings: LaunchAssetBinding[];
  detectedCycles: Id[][];
}

export interface CertificateVerificationResult {
  valid: boolean;
  computedDigestSha256: string;
  reasons: string[];
}

interface CertificateCanonicalPayload {
  version: 'rw-cert-v1';
  campaignId: Id;
  launchId: Id;
  launchCode: string;
  jiraIssueKey: string | null;
  snapshotRevision: number;
  evaluatedAtIso: IsoTimestamp;
  decision: 'CLEARED' | 'BLOCKED';
  clearanceState: ClearanceState;
  windowStartIso: IsoDate;
  windowEndIso: IsoDate;
  territories: Territory[];
  channels: Channel[];
  checkedAssetIds: Id[];
  blockedAssetIds: Id[];
  violationCount: number;
  earliestExpiryIso: IsoDate | null;
  earliestExpiryMs: number | null;
}

/**
 * Cycle-safe BFS traversal of `Launch -> CompositeDeliverable (nested DAG) -> AtomicRightsAsset`.
 * Returns deterministic shortest deliverable chains for every referenced asset.
 */
export function traverseLaunchAssetGraph(
  launch: CampaignLaunch,
  deliverablesById: ReadonlyMap<Id, CompositeDeliverable>,
  assetsById: ReadonlyMap<Id, AtomicRightsAsset>,
): LaunchGraphTraversal {
  const visitedDeliverables = new Set<Id>();
  const referencedDeliverableIds: Id[] = [];
  const assetBindingById = new Map<Id, LaunchAssetBinding>();
  const detectedCycles: Id[][] = [];

  const queue: Array<{ deliverableId: Id; chain: Id[] }> = [];
  for (const rootDelivId of launch.deliverableIds) {
    queue.push({ deliverableId: rootDelivId, chain: [rootDelivId] });
  }

  let head = 0;
  while (head < queue.length) {
    const { deliverableId, chain } = queue[head++];
    if (visitedDeliverables.has(deliverableId)) {
      continue;
    }
    visitedDeliverables.add(deliverableId);
    referencedDeliverableIds.push(deliverableId);

    const deliverable = deliverablesById.get(deliverableId);
    if (!deliverable) continue;

    for (const assetId of deliverable.assetIds) {
      if (!assetBindingById.has(assetId)) {
        assetBindingById.set(assetId, {
          assetId,
          deliverableId,
          deliverableChain: chain,
          asset: assetsById.get(assetId),
        });
      }
    }

    for (const childId of deliverable.childDeliverableIds ?? []) {
      if (chain.includes(childId)) {
        detectedCycles.push([...chain, childId]);
        continue;
      }
      if (!visitedDeliverables.has(childId)) {
        queue.push({ deliverableId: childId, chain: [...chain, childId] });
      }
    }
  }

  return {
    referencedDeliverableIds,
    assetBindings: Array.from(assetBindingById.values()),
    detectedCycles,
  };
}

/** Allocates `launch.mediaBudgetUsd` deterministically across all `(territory, channel)` cells. */
export function computeCellBudgets(launch: CampaignLaunch): Map<string, number> {
  const keys: string[] = [];
  for (const territory of launch.territories) {
    for (const channel of launch.channels) {
      keys.push(`${territory}::${channel}`);
    }
  }

  const budgets = new Map<string, number>();
  if (keys.length === 0) return budgets;

  const explicitMap = new Map<string, number>();
  for (const slice of launch.sliceBudgets ?? []) {
    const key = `${slice.territory}::${slice.channel}`;
    if (keys.includes(key)) {
      explicitMap.set(key, Math.max(0, Math.round(slice.mediaBudgetUsd)));
    }
  }

  let explicitSum = 0;
  const unallocatedKeys: string[] = [];
  for (const key of keys) {
    const explicit = explicitMap.get(key);
    if (explicit !== undefined) {
      budgets.set(key, explicit);
      explicitSum += explicit;
    } else {
      unallocatedKeys.push(key);
    }
  }

  if (unallocatedKeys.length > 0) {
    const remaining = Math.max(0, Math.round(launch.mediaBudgetUsd) - explicitSum);
    const base = Math.floor(remaining / unallocatedKeys.length);
    const rem = remaining - base * unallocatedKeys.length;
    for (let i = 0; i < unallocatedKeys.length; i++) {
      budgets.set(unallocatedKeys[i], base + (i < rem ? 1 : 0));
    }
  }

  return budgets;
}

function buildWitnessPath(
  launch: CampaignLaunch,
  binding: LaunchAssetBinding,
  deliverablesById: ReadonlyMap<Id, CompositeDeliverable>,
  extra?: { grantId?: Id; exclusivityId?: Id },
): RightsWitnessPath {
  const chainCodes = binding.deliverableChain.map((id) => deliverablesById.get(id)?.code ?? id);
  const assetCode = binding.asset?.code ?? binding.assetId;
  const assetName = binding.asset?.name ?? `Missing Asset (${binding.assetId})`;
  return {
    launchId: launch.id,
    launchCode: launch.launchCode,
    deliverableChain: [...binding.deliverableChain],
    assetId: binding.assetId,
    assetCode,
    assetName,
    grantId: extra?.grantId,
    exclusivityId: extra?.exclusivityId,
    formattedPath: [launch.jiraIssueKey || launch.launchCode, ...chainCodes, assetCode].join(' → '),
  };
}

function resolveClearanceState(
  blockingViolations: readonly RightsViolation[],
  headroomDays: number | null,
): ClearanceState {
  if (blockingViolations.length > 0) {
    const kinds = new Set<RightsViolationKind>(blockingViolations.map((v) => v.kind));
    if (kinds.has('LICENSE_REVOKED')) return 'LICENSE_REVOKED';
    if (kinds.has('UNKNOWN_MISSING_RELEASE')) return 'UNKNOWN_MISSING_RELEASE';
    if (kinds.has('EXCLUSIVITY_CLASH')) return 'BLOCKED_EXCLUSIVITY';
    if (kinds.has('WINDOW_EXPIRED') || kinds.has('WINDOW_NOT_YET_ACTIVE')) return 'BLOCKED_EXPIRED';
    if (kinds.has('TERRITORY_UNCOVERED')) return 'BLOCKED_TERRITORY';
    if (kinds.has('CHANNEL_UNCOVERED')) return 'BLOCKED_CHANNEL';
  }
  if (headroomDays !== null && headroomDays <= EXPIRING_SOON_HEADROOM_DAYS) {
    return 'EXPIRING_SOON';
  }
  return 'CLEARED';
}

function minIsoDate(a: IsoDate | null, b: IsoDate | null): IsoDate | null {
  if (a === null) return b;
  if (b === null) return a;
  return diffDaysIso(a, b) < 0 ? b : a;
}

function makeViolationId(
  launchId: Id,
  assetId: Id,
  territory: Territory,
  channel: Channel,
  kind: RightsViolationKind,
  suffix?: string,
): Id {
  return suffix
    ? `viol:${launchId}:${assetId}:${territory}:${channel}:${kind}:${suffix}`
    : `viol:${launchId}:${assetId}:${territory}:${channel}:${kind}`;
}

function buildClearanceCertificate(
  snapshot: CampaignSnapshot,
  launch: CampaignLaunch,
  evaluatedAtIso: IsoTimestamp,
  clearanceState: ClearanceState,
  isCleared: boolean,
  referencedAssetIds: readonly Id[],
  blockedAssetIds: readonly Id[],
  violationCount: number,
  earliestExpiryIso: IsoDate | null,
  earliestExpiryMs: number | null,
): ClearanceCertificate {
  const checkedAssetIds = [...referencedAssetIds].sort();
  const sortedBlockedAssetIds = [...blockedAssetIds].sort();
  const decision: 'CLEARED' | 'BLOCKED' = isCleared ? 'CLEARED' : 'BLOCKED';

  const payload: CertificateCanonicalPayload = {
    version: 'rw-cert-v1',
    campaignId: snapshot.campaignId,
    launchId: launch.id,
    launchCode: launch.launchCode,
    jiraIssueKey: launch.jiraIssueKey ?? null,
    snapshotRevision: snapshot.revision,
    evaluatedAtIso,
    decision,
    clearanceState,
    windowStartIso: launch.windowStartIso,
    windowEndIso: launch.windowEndIso,
    territories: [...launch.territories].sort(),
    channels: [...launch.channels].sort(),
    checkedAssetIds,
    blockedAssetIds: sortedBlockedAssetIds,
    violationCount,
    earliestExpiryIso,
    earliestExpiryMs,
  };

  const canonicalPayload = canonicalJson(payload);
  const digestSha256 = sha256HexSync(canonicalPayload);

  return {
    version: 'rw-cert-v1',
    campaignId: snapshot.campaignId,
    launchId: launch.id,
    launchCode: launch.launchCode,
    jiraIssueKey: launch.jiraIssueKey,
    snapshotRevision: snapshot.revision,
    evaluatedAtIso,
    decision,
    clearanceState,
    checkedAssetIds,
    violationCount,
    earliestExpiryIso,
    earliestExpiryMs,
    canonicalPayload,
    digestSha256,
  };
}

/**
 * Evaluates a single `CampaignLaunch` against all 4D rights, fail-closed release checks,
 * interval union coverage, and competitor exclusivity rules.
 */
export function evaluateLaunchClearance(
  snapshot: CampaignSnapshot,
  launchId: Id,
  options?: EvaluateClearanceOptions,
): LaunchClearanceEvaluation {
  const launch = snapshot.launches.find((l) => l.id === launchId);
  if (!launch) {
    throw new Error(`Launch "${launchId}" not found in campaign "${snapshot.campaignId}"`);
  }

  const deliverablesById = new Map<Id, CompositeDeliverable>(
    snapshot.deliverables.map((d) => [d.id, d]),
  );
  const assetsById = new Map<Id, AtomicRightsAsset>(snapshot.assets.map((a) => [a.id, a]));

  return evaluateLaunchInternal(snapshot, launch, deliverablesById, assetsById, options);
}

function evaluateLaunchInternal(
  snapshot: CampaignSnapshot,
  launch: CampaignLaunch,
  deliverablesById: ReadonlyMap<Id, CompositeDeliverable>,
  assetsById: ReadonlyMap<Id, AtomicRightsAsset>,
  options?: EvaluateClearanceOptions,
): LaunchClearanceEvaluation {
  const evaluatedAtIso = options?.evaluatedAtIso ?? snapshot.updatedAtIso;
  const traversal = traverseLaunchAssetGraph(launch, deliverablesById, assetsById);
  const cellBudgets = computeCellBudgets(launch);

  const effectiveCategories = new Set([
    ...snapshot.brandCategories,
    ...launch.competitorCategories,
  ]);

  const validLaunchWindow =
    isValidIsoDate(launch.windowStartIso) &&
    isValidIsoDate(launch.windowEndIso) &&
    diffDaysIso(launch.windowStartIso, launch.windowEndIso) >= 0;

  const allViolations: RightsViolation[] = [];
  const allWarnings: RightsViolation[] = [];
  const launchBlockedAssets = new Set<Id>();
  const matrixCells: MatrixCellStatus[] = [];

  let launchEarliestExpiryIso: IsoDate | null = null;
  let hasExclusivityClash = false;

  for (const territory of launch.territories) {
    for (const channel of launch.channels) {
      const cellKey = `${territory}::${channel}`;
      const cellBudget = cellBudgets.get(cellKey) ?? 0;
      const cellViolations: RightsViolation[] = [];
      const cellBlockingAssets = new Set<Id>();
      let cellEarliestExpiryIso: IsoDate | null = null;

      if (!validLaunchWindow) {
        const syntheticWitness: RightsWitnessPath = {
          launchId: launch.id,
          launchCode: launch.launchCode,
          deliverableChain: [...launch.deliverableIds],
          assetId: 'LAUNCH_WINDOW',
          assetCode: 'LAUNCH_WINDOW',
          assetName: 'Launch Date Window',
          formattedPath: `${launch.jiraIssueKey || launch.launchCode} → LAUNCH_WINDOW`,
        };
        const v: RightsViolation = {
          id: makeViolationId(launch.id, 'LAUNCH_WINDOW', territory, channel, 'WINDOW_EXPIRED'),
          kind: 'WINDOW_EXPIRED',
          severity: 'BLOCKING',
          launchId: launch.id,
          deliverableId: launch.deliverableIds[0] ?? launch.id,
          assetId: 'LAUNCH_WINDOW',
          territory,
          channel,
          requiredStartIso: launch.windowStartIso,
          requiredEndIso: launch.windowEndIso,
          reason: `Invalid launch window "${launch.windowStartIso}..${launch.windowEndIso}" (fail-closed).`,
          witness: syntheticWitness,
        };
        cellViolations.push(v);
        allViolations.push(v);
      }

      for (const binding of traversal.assetBindings) {
        const asset = binding.asset;

        // 1. Missing atomic asset -> fail-closed
        if (!asset) {
          const witness = buildWitnessPath(launch, binding, deliverablesById);
          const v: RightsViolation = {
            id: makeViolationId(
              launch.id,
              binding.assetId,
              territory,
              channel,
              'UNKNOWN_MISSING_RELEASE',
              'missing-asset',
            ),
            kind: 'UNKNOWN_MISSING_RELEASE',
            severity: 'BLOCKING',
            launchId: launch.id,
            deliverableId: binding.deliverableId,
            assetId: binding.assetId,
            territory,
            channel,
            requiredStartIso: launch.windowStartIso,
            requiredEndIso: launch.windowEndIso,
            reason: `Referenced asset "${binding.assetId}" is missing from the campaign asset registry (fail-closed).`,
            witness,
          };
          cellViolations.push(v);
          allViolations.push(v);
          cellBlockingAssets.add(binding.assetId);
          launchBlockedAssets.add(binding.assetId);
          continue;
        }

        // 2. Fail-closed release status check
        if (asset.releaseStatus === 'REVOKED') {
          const witness = buildWitnessPath(launch, binding, deliverablesById);
          const v: RightsViolation = {
            id: makeViolationId(launch.id, asset.id, territory, channel, 'LICENSE_REVOKED'),
            kind: 'LICENSE_REVOKED',
            severity: 'BLOCKING',
            launchId: launch.id,
            deliverableId: binding.deliverableId,
            assetId: asset.id,
            territory,
            channel,
            requiredStartIso: launch.windowStartIso,
            requiredEndIso: launch.windowEndIso,
            reason: `${asset.code} (${asset.name}) license has been REVOKED by licensor ${asset.licensor}.`,
            witness,
          };
          cellViolations.push(v);
          allViolations.push(v);
          cellBlockingAssets.add(asset.id);
          launchBlockedAssets.add(asset.id);
        } else if (asset.releaseStatus !== 'SIGNED_VERIFIED') {
          const witness = buildWitnessPath(launch, binding, deliverablesById);
          const v: RightsViolation = {
            id: makeViolationId(
              launch.id,
              asset.id,
              territory,
              channel,
              'UNKNOWN_MISSING_RELEASE',
            ),
            kind: 'UNKNOWN_MISSING_RELEASE',
            severity: 'BLOCKING',
            launchId: launch.id,
            deliverableId: binding.deliverableId,
            assetId: asset.id,
            territory,
            channel,
            requiredStartIso: launch.windowStartIso,
            requiredEndIso: launch.windowEndIso,
            reason: `${asset.code} (${asset.name}) release status is ${asset.releaseStatus} (fail-closed until SIGNED_VERIFIED).`,
            witness,
          };
          cellViolations.push(v);
          allViolations.push(v);
          cellBlockingAssets.add(asset.id);
          launchBlockedAssets.add(asset.id);
        } else if (validLaunchWindow) {
          // 3. 4D Grant containment (Territory -> Channel -> Date Window Union)
          const territoryGrants = asset.grants.filter((g) =>
            grantCoversTerritory(g.territories, g.excludedTerritories, territory),
          );

          if (territoryGrants.length === 0) {
            const witness = buildWitnessPath(launch, binding, deliverablesById);
            const v: RightsViolation = {
              id: makeViolationId(launch.id, asset.id, territory, channel, 'TERRITORY_UNCOVERED'),
              kind: 'TERRITORY_UNCOVERED',
              severity: 'BLOCKING',
              launchId: launch.id,
              deliverableId: binding.deliverableId,
              assetId: asset.id,
              territory,
              channel,
              requiredStartIso: launch.windowStartIso,
              requiredEndIso: launch.windowEndIso,
              reason: `${asset.code} (${asset.name}) has no active grant covering territory ${territory}.`,
              witness,
            };
            cellViolations.push(v);
            allViolations.push(v);
            cellBlockingAssets.add(asset.id);
            launchBlockedAssets.add(asset.id);
          } else {
            const sliceGrants = territoryGrants.filter((g) =>
              grantCoversChannel(g.channels, g.excludedChannels, channel),
            );

            if (sliceGrants.length === 0) {
              const witness = buildWitnessPath(launch, binding, deliverablesById);
              const v: RightsViolation = {
                id: makeViolationId(launch.id, asset.id, territory, channel, 'CHANNEL_UNCOVERED'),
                kind: 'CHANNEL_UNCOVERED',
                severity: 'BLOCKING',
                launchId: launch.id,
                deliverableId: binding.deliverableId,
                assetId: asset.id,
                territory,
                channel,
                requiredStartIso: launch.windowStartIso,
                requiredEndIso: launch.windowEndIso,
                reason: `${asset.code} (${asset.name}) covers ${territory} but has no grant for channel ${channel}.`,
                witness,
              };
              cellViolations.push(v);
              allViolations.push(v);
              cellBlockingAssets.add(asset.id);
              launchBlockedAssets.add(asset.id);
            } else {
              const coverage = evaluateIntervalUnionCoverage(
                sliceGrants.map((g) => ({
                  grantId: g.id,
                  validFromIso: g.validFromIso,
                  validUntilIso: g.validUntilIso,
                })),
                launch.windowStartIso,
                launch.windowEndIso,
              );

              if (coverage.covered && coverage.effectiveValidUntilIso) {
                cellEarliestExpiryIso = minIsoDate(
                  cellEarliestExpiryIso,
                  coverage.effectiveValidUntilIso,
                );
                launchEarliestExpiryIso = minIsoDate(
                  launchEarliestExpiryIso,
                  coverage.effectiveValidUntilIso,
                );

                const assetHeadroom = diffDaysIso(
                  launch.windowEndIso,
                  coverage.effectiveValidUntilIso,
                );
                if (assetHeadroom <= EXPIRING_SOON_HEADROOM_DAYS) {
                  const witness = buildWitnessPath(launch, binding, deliverablesById, {
                    grantId: coverage.referenceGrantId,
                  });
                  allWarnings.push({
                    id: makeViolationId(
                      launch.id,
                      asset.id,
                      territory,
                      channel,
                      'WINDOW_EXPIRED',
                      'expiring-soon',
                    ),
                    kind: 'WINDOW_EXPIRED',
                    severity: 'WARNING',
                    launchId: launch.id,
                    deliverableId: binding.deliverableId,
                    assetId: asset.id,
                    territory,
                    channel,
                    requiredStartIso: launch.windowStartIso,
                    requiredEndIso: launch.windowEndIso,
                    grantValidFromIso: coverage.effectiveValidFromIso,
                    grantValidUntilIso: coverage.effectiveValidUntilIso,
                    uncoveredDays: 0,
                    reason: `${asset.code} (${asset.name}) expires ${coverage.effectiveValidUntilIso} in ${territory}/${channel} (${assetHeadroom}d headroom after ${launch.windowEndIso}).`,
                    witness,
                  });
                }
              } else {
                const kind = coverage.failureKind ?? 'WINDOW_EXPIRED';
                const witness = buildWitnessPath(launch, binding, deliverablesById, {
                  grantId: coverage.referenceGrantId,
                });
                const detail =
                  kind === 'WINDOW_NOT_YET_ACTIVE'
                    ? `${asset.code} (${asset.name}) rights in ${territory}/${channel} do not begin until ${coverage.effectiveValidFromIso ?? 'unknown'} (${coverage.uncoveredDays}d uncovered before launch window ${launch.windowStartIso}..${launch.windowEndIso}).`
                    : `${asset.code} (${asset.name}) rights in ${territory}/${channel} expire ${coverage.effectiveValidUntilIso ?? 'before launch'} < ${launch.windowEndIso} (${coverage.uncoveredDays}d uncovered).`;
                const v: RightsViolation = {
                  id: makeViolationId(launch.id, asset.id, territory, channel, kind),
                  kind,
                  severity: 'BLOCKING',
                  launchId: launch.id,
                  deliverableId: binding.deliverableId,
                  assetId: asset.id,
                  territory,
                  channel,
                  requiredStartIso: launch.windowStartIso,
                  requiredEndIso: launch.windowEndIso,
                  grantValidFromIso: coverage.effectiveValidFromIso,
                  grantValidUntilIso: coverage.effectiveValidUntilIso,
                  uncoveredDays: coverage.uncoveredDays,
                  reason: detail,
                  witness,
                };
                cellViolations.push(v);
                allViolations.push(v);
                cellBlockingAssets.add(asset.id);
                launchBlockedAssets.add(asset.id);
              }
            }
          }
        }

        // 4. Competitor Exclusivity 4D Intersection Check (always evaluated so clashes are never masked)
        if (validLaunchWindow && asset.exclusivityRestrictions.length > 0) {
          for (const excl of asset.exclusivityRestrictions) {
            if (!effectiveCategories.has(excl.category)) continue;
            if (!excl.territories.some((t) => territoriesOverlap(t, territory))) continue;
            if (!excl.channels.includes(channel)) continue;
            if (
              !dateIntervalsOverlap(
                excl.validFromIso,
                excl.validUntilIso,
                launch.windowStartIso,
                launch.windowEndIso,
              )
            ) {
              continue;
            }

            hasExclusivityClash = true;
            const witness = buildWitnessPath(launch, binding, deliverablesById, {
              exclusivityId: excl.id,
            });
            const v: RightsViolation = {
              id: makeViolationId(
                launch.id,
                asset.id,
                territory,
                channel,
                'EXCLUSIVITY_CLASH',
                excl.id,
              ),
              kind: 'EXCLUSIVITY_CLASH',
              severity: 'BLOCKING',
              launchId: launch.id,
              deliverableId: binding.deliverableId,
              assetId: asset.id,
              territory,
              channel,
              requiredStartIso: launch.windowStartIso,
              requiredEndIso: launch.windowEndIso,
              grantValidFromIso: excl.validFromIso,
              grantValidUntilIso: excl.validUntilIso,
              competitorName: excl.competitorName,
              competitorCategory: excl.category,
              reason: `${asset.code} (${asset.name}) clashes with ${excl.category} exclusivity (${excl.competitorName}, ${excl.clauseReference}) in ${territory}/${channel}.`,
              witness,
            };
            cellViolations.push(v);
            allViolations.push(v);
            cellBlockingAssets.add(asset.id);
            launchBlockedAssets.add(asset.id);
          }
        }
      }

      const cellHeadroom =
        validLaunchWindow && cellEarliestExpiryIso !== null
          ? diffDaysIso(launch.windowEndIso, cellEarliestExpiryIso)
          : null;
      const cellState = resolveClearanceState(cellViolations, cellHeadroom);
      const cellCleared = cellViolations.length === 0;

      matrixCells.push({
        territory,
        channel,
        state: cellState,
        isCleared: cellCleared,
        earliestExpiryIso: cellEarliestExpiryIso,
        headroomDays: cellHeadroom,
        blockingAssetIds: Array.from(cellBlockingAssets).sort(),
        violationCount: cellViolations.length,
        mediaBudgetUsd: cellBudget,
      });
    }
  }

  const launchHeadroomDays =
    validLaunchWindow && launchEarliestExpiryIso !== null
      ? diffDaysIso(launch.windowEndIso, launchEarliestExpiryIso)
      : null;

  const clearanceState = resolveClearanceState(allViolations, launchHeadroomDays);
  const isCleared = allViolations.length === 0;
  const earliestExpiryMs =
    launchEarliestExpiryIso !== null ? isoDateEndOfDayMs(launchEarliestExpiryIso) : null;
  const referencedAssetIds = traversal.assetBindings.map((b) => b.assetId).sort();
  const blockedAssetIds = Array.from(launchBlockedAssets).sort();
  const mediaAtRiskUsd = isCleared ? 0 : launch.mediaBudgetUsd;

  const certificate = buildClearanceCertificate(
    snapshot,
    launch,
    evaluatedAtIso,
    clearanceState,
    isCleared,
    referencedAssetIds,
    blockedAssetIds,
    allViolations.length,
    launchEarliestExpiryIso,
    earliestExpiryMs,
  );

  const primaryReason = isCleared
    ? clearanceState === 'EXPIRING_SOON'
      ? `Cleared with ${launchHeadroomDays}d headroom (earliest expiry ${launchEarliestExpiryIso}).`
      : 'All 4D territory, channel, date-window, release, and exclusivity proofs passed.'
    : allViolations[0]?.reason ?? `Launch blocked (${clearanceState}).`;

  const workflowGate: WorkflowGateProjection = {
    launchAllowed: isCleared,
    clearanceState,
    reason: primaryReason,
    earliestExpiryIso: launchEarliestExpiryIso,
    earliestExpiryMs,
    blockedAssetCount: blockedAssetIds.length,
    mediaAtRiskUsd,
    hasExclusivityClash,
    certificateHash: certificate.digestSha256,
    snapshotRevision: snapshot.revision,
    projectedAtIso: evaluatedAtIso,
  };

  return {
    launchId: launch.id,
    launchCode: launch.launchCode,
    jiraIssueKey: launch.jiraIssueKey,
    clearanceState,
    isCleared,
    headroomDays: launchHeadroomDays,
    earliestExpiryIso: launchEarliestExpiryIso,
    earliestExpiryMs,
    mediaBudgetUsd: launch.mediaBudgetUsd,
    mediaAtRiskUsd,
    referencedDeliverableIds: traversal.referencedDeliverableIds,
    referencedAssetIds,
    blockedAssetIds,
    hasExclusivityClash,
    violations: allViolations,
    warnings: allWarnings,
    matrixCells,
    certificate,
    workflowGate,
  };
}

/**
 * Evaluates every launch in a `CampaignSnapshot` and builds the campaign-wide
 * clearance rollup and reverse `assetUsageIndex`.
 */
export function evaluateCampaignClearance(
  snapshot: CampaignSnapshot,
  options?: EvaluateClearanceOptions,
): CampaignClearanceSummary {
  const evaluatedAtIso = options?.evaluatedAtIso ?? snapshot.updatedAtIso;
  const deliverablesById = new Map<Id, CompositeDeliverable>(
    snapshot.deliverables.map((d) => [d.id, d]),
  );
  const assetsById = new Map<Id, AtomicRightsAsset>(snapshot.assets.map((a) => [a.id, a]));

  const launchEvaluations: Record<Id, LaunchClearanceEvaluation> = {};
  let clearedLaunchCount = 0;
  let blockedLaunchCount = 0;
  let expiringSoonLaunchCount = 0;
  let totalMediaBudgetUsd = 0;
  let mediaAtRiskUsd = 0;
  let hasAnyExclusivityClash = false;

  for (const launch of snapshot.launches) {
    const ev = evaluateLaunchInternal(snapshot, launch, deliverablesById, assetsById, {
      evaluatedAtIso,
    });
    launchEvaluations[launch.id] = ev;
    totalMediaBudgetUsd += ev.mediaBudgetUsd;
    mediaAtRiskUsd += ev.mediaAtRiskUsd;
    if (ev.isCleared) {
      clearedLaunchCount++;
      if (ev.clearanceState === 'EXPIRING_SOON') {
        expiringSoonLaunchCount++;
      }
    } else {
      blockedLaunchCount++;
    }
    if (ev.hasExclusivityClash) {
      hasAnyExclusivityClash = true;
    }
  }

  // Build transitive deliverable -> asset reachability for assetUsageIndex
  const deliverableAssetsCache = new Map<Id, Set<Id>>();
  const collectDeliverableAssets = (delivId: Id, activePath: Set<Id>): Set<Id> => {
    const cached = deliverableAssetsCache.get(delivId);
    if (cached) return cached;
    const result = new Set<Id>();
    const deliv = deliverablesById.get(delivId);
    if (!deliv) return result;
    for (const aId of deliv.assetIds) result.add(aId);
    activePath.add(delivId);
    for (const childId of deliv.childDeliverableIds ?? []) {
      if (activePath.has(childId)) continue;
      for (const aId of collectDeliverableAssets(childId, activePath)) {
        result.add(aId);
      }
    }
    activePath.delete(delivId);
    deliverableAssetsCache.set(delivId, result);
    return result;
  };

  const deliverablesUsingAsset = new Map<Id, Set<Id>>();
  for (const deliv of snapshot.deliverables) {
    const reached = collectDeliverableAssets(deliv.id, new Set<Id>());
    for (const assetId of reached) {
      let set = deliverablesUsingAsset.get(assetId);
      if (!set) {
        set = new Set<Id>();
        deliverablesUsingAsset.set(assetId, set);
      }
      set.add(deliv.id);
    }
  }

  const assetUsageIndex: Record<Id, AssetUsageRecord> = {};
  const allAssetIds = new Set<Id>(snapshot.assets.map((a) => a.id));
  for (const ev of Object.values(launchEvaluations)) {
    for (const aId of ev.referencedAssetIds) allAssetIds.add(aId);
  }

  for (const assetId of Array.from(allAssetIds).sort()) {
    const launchIds: Id[] = [];
    const blockedLaunchIds: Id[] = [];
    let totalMediaUsd = 0;
    let assetMediaAtRiskUsd = 0;

    for (const launch of snapshot.launches) {
      const ev = launchEvaluations[launch.id];
      if (ev.referencedAssetIds.includes(assetId)) {
        launchIds.push(launch.id);
        totalMediaUsd += launch.mediaBudgetUsd;
        if (ev.blockedAssetIds.includes(assetId)) {
          blockedLaunchIds.push(launch.id);
          assetMediaAtRiskUsd += launch.mediaBudgetUsd;
        }
      }
    }

    assetUsageIndex[assetId] = {
      assetId,
      deliverableIds: Array.from(deliverablesUsingAsset.get(assetId) ?? []).sort(),
      launchIds,
      blockedLaunchIds,
      totalMediaUsd,
      mediaAtRiskUsd: assetMediaAtRiskUsd,
    };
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
    protectedMediaUsd: totalMediaBudgetUsd - mediaAtRiskUsd,
    mediaAtRiskUsd,
    hasAnyExclusivityClash,
    launchEvaluations,
    assetUsageIndex,
  };
}

/**
 * Browser- and Node-verifiable SHA-256 `ClearanceCertificate` verifier.
 *
 * - Without `snapshot`: verifies SHA-256 digest integrity, canonical JSON form, and
 *   field-for-field consistency between the signed payload and certificate envelope.
 * - With `snapshot`: additionally re-runs Solver 1 against `snapshot` to detect
 *   tampered windows, forged `isCleared`, missing assets, or stale revisions.
 */
export function verifyClearanceCertificate(
  certificate: ClearanceCertificate,
  snapshot?: CampaignSnapshot,
): CertificateVerificationResult {
  const reasons: string[] = [];
  const computedDigestSha256 = sha256HexSync(certificate.canonicalPayload ?? '');

  if (certificate.version !== 'rw-cert-v1') {
    reasons.push(`Unsupported certificate version "${String(certificate.version)}".`);
  }

  if (computedDigestSha256 !== certificate.digestSha256) {
    reasons.push(
      `Digest mismatch: expected ${computedDigestSha256}, certificate carries ${certificate.digestSha256}.`,
    );
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    const raw = JSON.parse(certificate.canonicalPayload);
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      reasons.push('canonicalPayload must encode a JSON object.');
    } else {
      parsed = raw as Record<string, unknown>;
      if (canonicalJson(parsed) !== certificate.canonicalPayload) {
        reasons.push('canonicalPayload is not in deterministic canonical JSON form.');
      }
    }
  } catch {
    reasons.push('canonicalPayload is not valid JSON.');
  }

  if (parsed) {
    const assertEq = (field: string, expected: unknown, actual: unknown): void => {
      if (expected !== actual) {
        reasons.push(`Field "${field}" mismatch between certificate and signed payload.`);
      }
    };

    assertEq('version', parsed.version, certificate.version);
    assertEq('campaignId', parsed.campaignId, certificate.campaignId);
    assertEq('launchId', parsed.launchId, certificate.launchId);
    assertEq('launchCode', parsed.launchCode, certificate.launchCode);
    assertEq('jiraIssueKey', parsed.jiraIssueKey, certificate.jiraIssueKey ?? null);
    assertEq('snapshotRevision', parsed.snapshotRevision, certificate.snapshotRevision);
    assertEq('evaluatedAtIso', parsed.evaluatedAtIso, certificate.evaluatedAtIso);
    assertEq('decision', parsed.decision, certificate.decision);
    assertEq('clearanceState', parsed.clearanceState, certificate.clearanceState);
    assertEq('violationCount', parsed.violationCount, certificate.violationCount);
    assertEq('earliestExpiryIso', parsed.earliestExpiryIso, certificate.earliestExpiryIso);
    assertEq('earliestExpiryMs', parsed.earliestExpiryMs, certificate.earliestExpiryMs);

    const payloadAssets = Array.isArray(parsed.checkedAssetIds) ? parsed.checkedAssetIds : null;
    if (
      !payloadAssets ||
      payloadAssets.length !== certificate.checkedAssetIds.length ||
      payloadAssets.some((id, idx) => id !== certificate.checkedAssetIds[idx])
    ) {
      reasons.push('checkedAssetIds mismatch between certificate and signed payload.');
    }

    const clearedStates: readonly ClearanceState[] = ['CLEARED', 'EXPIRING_SOON'];
    if (certificate.decision === 'CLEARED') {
      if (certificate.violationCount !== 0) {
        reasons.push('Forged CLEARED decision with non-zero violationCount.');
      }
      if (!clearedStates.includes(certificate.clearanceState)) {
        reasons.push(
          `Forged CLEARED decision with blocking state "${certificate.clearanceState}".`,
        );
      }
    } else if (certificate.decision === 'BLOCKED') {
      if (clearedStates.includes(certificate.clearanceState)) {
        reasons.push(
          `Inconsistent BLOCKED decision with non-blocking state "${certificate.clearanceState}".`,
        );
      }
      if (certificate.violationCount <= 0) {
        reasons.push('Inconsistent BLOCKED decision with zero violationCount.');
      }
    } else {
      reasons.push(`Unknown certificate decision "${String(certificate.decision)}".`);
    }

    if (certificate.earliestExpiryIso !== null) {
      if (!isValidIsoDate(certificate.earliestExpiryIso)) {
        reasons.push(`Invalid earliestExpiryIso "${certificate.earliestExpiryIso}".`);
      } else if (certificate.earliestExpiryMs !== isoDateEndOfDayMs(certificate.earliestExpiryIso)) {
        reasons.push('earliestExpiryMs does not match earliestExpiryIso 23:59:59.999Z.');
      }
    } else if (certificate.earliestExpiryMs !== null) {
      reasons.push('earliestExpiryMs must be null when earliestExpiryIso is null.');
    }
  }

  if (snapshot) {
    if (snapshot.campaignId !== certificate.campaignId) {
      reasons.push(
        `Snapshot campaignId "${snapshot.campaignId}" does not match certificate "${certificate.campaignId}".`,
      );
    } else if (snapshot.revision !== certificate.snapshotRevision) {
      reasons.push(
        `Snapshot revision ${snapshot.revision} does not match certificate revision ${certificate.snapshotRevision}.`,
      );
    } else {
      const launchExists = snapshot.launches.some((l) => l.id === certificate.launchId);
      if (!launchExists) {
        reasons.push(`Launch "${certificate.launchId}" not found in snapshot.`);
      } else {
        const recomputed = evaluateLaunchClearance(snapshot, certificate.launchId, {
          evaluatedAtIso: certificate.evaluatedAtIso,
        });
        if (recomputed.certificate.digestSha256 !== certificate.digestSha256) {
          reasons.push(
            `Snapshot re-evaluation digest ${recomputed.certificate.digestSha256} does not match certificate digest ${certificate.digestSha256}.`,
          );
        }
      }
    }
  }

  return {
    valid: reasons.length === 0,
    computedDigestSha256,
    reasons,
  };
}
