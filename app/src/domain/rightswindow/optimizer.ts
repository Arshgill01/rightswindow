/**
 * RightsWindow — Solver 3: Exact Branch-and-Bound Minimum-Cost Substitution
 * & Phase B Minimum-Revenue-Loss Territory/Channel Carve-Out Optimizer
 *
 * Pure TypeScript — ZERO Forge or Node-only imports.
 */

import { evaluateCampaignClearance } from './clearance';
import {
  addDaysToIsoDate,
  dateIntervalsOverlap,
  diffDaysIso,
  evaluateIntervalUnionCoverage,
  grantCoversSlice,
  isValidIsoDate,
  territoriesOverlap,
} from './territories';
import type {
  AssetSwapSpec,
  AtomicRightsAsset,
  CampaignClearanceSummary,
  CampaignLaunch,
  CampaignSnapshot,
  CarveOutPlanResult,
  Id,
  MinCostSwapPlan,
  RecommendedRemediationStrategy,
  SwapPlanResult,
  TerritoryCarveOutSlice,
} from './types';

export const DEFAULT_MAX_EXPLORED_STATES = 25_000;

export interface ApplyDateSlipResult {
  snapshot: CampaignSnapshot;
  affectedLaunchIds: Id[];
  cascadedFromByLaunchId: Record<Id, Id | undefined>;
}

export interface ComputeMinCostSwapOptions {
  targetLaunchIds?: Id[];
  slipOverlay?: {
    launchId: Id;
    slipDays: number;
    cascadeDependents?: boolean;
  };
  allowCarveOut?: boolean;
  maxBudgetUsd?: number;
  /** Maximum Branch-and-Bound node expansions before failing closed to FEASIBLE_UNPROVEN. */
  maxExploredStates?: number;
}

export interface AssetSwapMutation {
  fromAssetId: Id;
  toAssetId: Id;
  deliverableIds?: Id[];
}

/** Deep-clones a CampaignSnapshot purely (no shared mutable arrays/objects). */
export function cloneCampaignSnapshot(snapshot: CampaignSnapshot): CampaignSnapshot {
  return {
    ...snapshot,
    brandCategories: [...snapshot.brandCategories],
    workflowGateWiring: snapshot.workflowGateWiring ? { ...snapshot.workflowGateWiring } : undefined,
    assets: snapshot.assets.map((a) => ({
      ...a,
      releaseAttestation: a.releaseAttestation ? { ...a.releaseAttestation } : undefined,
      grants: a.grants.map((g) => ({
        ...g,
        territories: [...g.territories],
        excludedTerritories: g.excludedTerritories ? [...g.excludedTerritories] : undefined,
        channels: [...g.channels],
        excludedChannels: g.excludedChannels ? [...g.excludedChannels] : undefined,
      })),
      exclusivityRestrictions: a.exclusivityRestrictions.map((ex) => ({
        ...ex,
        territories: [...ex.territories],
        channels: [...ex.channels],
      })),
      replacesAssetIds: a.replacesAssetIds ? [...a.replacesAssetIds] : undefined,
    })),
    deliverables: snapshot.deliverables.map((d) => ({
      ...d,
      assetIds: [...d.assetIds],
      childDeliverableIds: d.childDeliverableIds ? [...d.childDeliverableIds] : undefined,
    })),
    launches: snapshot.launches.map((l) => ({
      ...l,
      territories: [...l.territories],
      channels: [...l.channels],
      sliceBudgets: l.sliceBudgets ? l.sliceBudgets.map((s) => ({ ...s })) : undefined,
      deliverableIds: [...l.deliverableIds],
      dependsOnLaunchIds: [...l.dependsOnLaunchIds],
      competitorCategories: [...l.competitorCategories],
    })),
  };
}

/**
 * Purely shifts `launchId` by `slipDays`, optionally cascading downstream along
 * `dependsOnLaunchIds` (cycle-safe BFS).
 */
export function applyDateSlipToSnapshot(
  snapshot: CampaignSnapshot,
  launchId: Id,
  slipDays: number,
  cascadeDependents = true,
): ApplyDateSlipResult {
  if (!Number.isInteger(slipDays)) {
    throw new Error(`slipDays must be an integer, received: ${slipDays}`);
  }
  const anchor = snapshot.launches.find((l) => l.id === launchId);
  if (!anchor) {
    throw new Error(`Launch "${launchId}" not found in campaign "${snapshot.campaignId}"`);
  }

  const dependentsOf = new Map<Id, Id[]>();
  for (const launch of snapshot.launches) {
    for (const upstreamId of launch.dependsOnLaunchIds) {
      let list = dependentsOf.get(upstreamId);
      if (!list) {
        list = [];
        dependentsOf.set(upstreamId, list);
      }
      list.push(launch.id);
    }
  }

  const cascadedFromByLaunchId: Record<Id, Id | undefined> = {};
  const shiftedSet = new Set<Id>([anchor.id]);
  cascadedFromByLaunchId[anchor.id] = undefined;

  if (cascadeDependents) {
    const queue: Id[] = [anchor.id];
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      for (const depId of dependentsOf.get(curr) ?? []) {
        if (!shiftedSet.has(depId)) {
          shiftedSet.add(depId);
          cascadedFromByLaunchId[depId] = curr;
          queue.push(depId);
        }
      }
    }
  }

  const cloned = cloneCampaignSnapshot(snapshot);
  const affectedLaunchIds: Id[] = [];

  for (const launch of cloned.launches) {
    if (shiftedSet.has(launch.id)) {
      launch.windowStartIso = addDaysToIsoDate(launch.windowStartIso, slipDays);
      launch.windowEndIso = addDaysToIsoDate(launch.windowEndIso, slipDays);
      affectedLaunchIds.push(launch.id);
    }
  }

  return {
    snapshot: cloned,
    affectedLaunchIds,
    cascadedFromByLaunchId,
  };
}

/**
 * Purely applies one or more asset swaps across composite deliverables in a cloned snapshot.
 * Deduplicates `deliverable.assetIds` when replacing into a deliverable that already holds `toAssetId`.
 */
export function applyAssetSwapsToSnapshot(
  snapshot: CampaignSnapshot,
  swaps: readonly AssetSwapMutation[],
): CampaignSnapshot {
  const cloned = cloneCampaignSnapshot(snapshot);
  for (const swap of swaps) {
    const scope = swap.deliverableIds ? new Set(swap.deliverableIds) : null;
    for (const deliv of cloned.deliverables) {
      if (scope && !scope.has(deliv.id)) continue;
      if (!deliv.assetIds.includes(swap.fromAssetId)) continue;
      const next: Id[] = [];
      for (const aId of deliv.assetIds) {
        const replaced = aId === swap.fromAssetId ? swap.toAssetId : aId;
        if (!next.includes(replaced)) {
          next.push(replaced);
        }
      }
      deliv.assetIds = next;
    }
  }
  return cloned;
}

/**
 * Exact 4D per-asset clearance predicate for a single launch (matches Solver 1 identically).
 */
function doesAssetClearLaunch(
  snapshot: CampaignSnapshot,
  launch: CampaignLaunch,
  asset: AtomicRightsAsset,
): boolean {
  if (asset.releaseStatus !== 'SIGNED_VERIFIED') return false;
  if (
    !isValidIsoDate(launch.windowStartIso) ||
    !isValidIsoDate(launch.windowEndIso) ||
    diffDaysIso(launch.windowStartIso, launch.windowEndIso) < 0
  ) {
    return false;
  }

  const effectiveCategories = new Set([
    ...snapshot.brandCategories,
    ...launch.competitorCategories,
  ]);

  for (const territory of launch.territories) {
    for (const channel of launch.channels) {
      const sliceGrants = asset.grants.filter((g) => grantCoversSlice(g, territory, channel));
      if (sliceGrants.length === 0) return false;

      const cov = evaluateIntervalUnionCoverage(
        sliceGrants.map((g) => ({
          grantId: g.id,
          validFromIso: g.validFromIso,
          validUntilIso: g.validUntilIso,
        })),
        launch.windowStartIso,
        launch.windowEndIso,
      );
      if (!cov.covered) return false;

      for (const excl of asset.exclusivityRestrictions) {
        if (!effectiveCategories.has(excl.category)) continue;
        if (!excl.territories.some((t) => territoriesOverlap(t, territory))) continue;
        if (!excl.channels.includes(channel)) continue;
        if (
          dateIntervalsOverlap(
            excl.validFromIso,
            excl.validUntilIso,
            launch.windowStartIso,
            launch.windowEndIso,
          )
        ) {
          return false;
        }
      }
    }
  }

  return true;
}

interface BranchOption {
  /** null represents NO_SWAP (keep original asset). */
  candidate: AtomicRightsAsset | null;
  costUsd: number;
  isSwap: boolean;
  /** Boolean array indexed by target blocked launch index `0..m-1`. */
  clearsTarget: boolean[];
  sortKey: string;
}

interface SearchIncumbent {
  mediaProtectedUsd: number;
  restoredCount: number;
  totalSwapCostUsd: number;
  swapCount: number;
  signature: string;
  chosenOptions: BranchOption[];
  restoredFlags: boolean[];
}

function isBetterIncumbent(a: SearchIncumbent, b: SearchIncumbent): boolean {
  if (a.mediaProtectedUsd !== b.mediaProtectedUsd) {
    return a.mediaProtectedUsd > b.mediaProtectedUsd;
  }
  if (a.restoredCount !== b.restoredCount) {
    return a.restoredCount > b.restoredCount;
  }
  if (a.totalSwapCostUsd !== b.totalSwapCostUsd) {
    return a.totalSwapCostUsd < b.totalSwapCostUsd;
  }
  if (a.swapCount !== b.swapCount) {
    return a.swapCount < b.swapCount;
  }
  return a.signature < b.signature;
}

function buildSwapSignature(
  blockingAssetIds: readonly Id[],
  choices: readonly BranchOption[],
): string {
  const parts: string[] = [];
  for (let i = 0; i < blockingAssetIds.length; i++) {
    const opt = choices[i];
    if (opt.candidate) {
      parts.push(`${blockingAssetIds[i]}->${opt.candidate.id}`);
    }
  }
  return parts.join(',');
}

function computeCarveOutPlan(
  snapshot: CampaignSnapshot,
  summary: CampaignClearanceSummary,
  initialBlockedLaunchIds: readonly Id[],
  initialMediaAtRiskUsd: number,
  allowCarveOut: boolean,
): CarveOutPlanResult {
  if (initialBlockedLaunchIds.length === 0) {
    return {
      status: 'NO_ACTION_NEEDED',
      slices: [],
      totalMediaLossUsd: 0,
      preservedMediaUsd: 0,
      summary: 'No blocked launches require territory or channel carve-out.',
    };
  }

  if (!allowCarveOut) {
    return {
      status: 'INFEASIBLE',
      slices: [],
      totalMediaLossUsd: initialMediaAtRiskUsd,
      preservedMediaUsd: 0,
      summary: 'Territory/channel carve-out disabled by caller policy.',
    };
  }

  const slices: TerritoryCarveOutSlice[] = [];
  let totalMediaLossUsd = 0;

  for (const launchId of initialBlockedLaunchIds) {
    const ev = summary.launchEvaluations[launchId];
    if (!ev) continue;
    for (const cell of ev.matrixCells) {
      if (cell.isCleared) continue;
      const cellViolation = ev.violations.find(
        (v) => v.territory === cell.territory && v.channel === cell.channel,
      );
      slices.push({
        launchId: ev.launchId,
        launchCode: ev.launchCode,
        territory: cell.territory,
        channel: cell.channel,
        mediaLossUsd: cell.mediaBudgetUsd,
        reason:
          cellViolation?.reason ??
          `${cell.territory}/${cell.channel} blocked (${cell.state}).`,
        blockingAssetIds: [...cell.blockingAssetIds],
      });
      totalMediaLossUsd += cell.mediaBudgetUsd;
    }
  }

  const preservedMediaUsd = Math.max(0, initialMediaAtRiskUsd - totalMediaLossUsd);
  const summaryText =
    `Carving out ${slices.length} blocked slice${slices.length === 1 ? '' : 's'} ` +
    `forfeits $${totalMediaLossUsd.toLocaleString('en-US')} media spend ` +
    `(preserves $${preservedMediaUsd.toLocaleString('en-US')} of $${initialMediaAtRiskUsd.toLocaleString('en-US')} at-risk budget).`;

  return {
    status: 'OPTIMAL',
    slices,
    totalMediaLossUsd,
    preservedMediaUsd,
    summary: summaryText,
  };
}

/**
 * Runs Solver 3:
 * - Phase A: Exact Branch-and-Bound Minimum-Cost Asset Substitution proving global optimality
 *   (`optimalityProven: true`) with zero regressions on previously cleared launches.
 * - Phase B: Exact Minimum-Revenue-Loss Territory/Channel Carve-Out comparison.
 */
export function computeMinCostSwap(
  snapshot: CampaignSnapshot,
  options?: ComputeMinCostSwapOptions,
): MinCostSwapPlan {
  const allowCarveOut = options?.allowCarveOut ?? true;
  const maxBudgetUsd = options?.maxBudgetUsd;
  const maxExploredStates = options?.maxExploredStates ?? DEFAULT_MAX_EXPLORED_STATES;

  let workingSnapshot = snapshot;
  let slipNewlyBlockedIds: Id[] | null = null;

  if (options?.slipOverlay) {
    const beforeSlipSummary = evaluateCampaignClearance(snapshot);
    const slipped = applyDateSlipToSnapshot(
      snapshot,
      options.slipOverlay.launchId,
      options.slipOverlay.slipDays,
      options.slipOverlay.cascadeDependents ?? true,
    );
    workingSnapshot = slipped.snapshot;
    const afterSlipSummary = evaluateCampaignClearance(workingSnapshot);
    slipNewlyBlockedIds = workingSnapshot.launches
      .filter(
        (l) =>
          beforeSlipSummary.launchEvaluations[l.id].isCleared &&
          !afterSlipSummary.launchEvaluations[l.id].isCleared,
      )
      .map((l) => l.id);
  }

  const summary = evaluateCampaignClearance(workingSnapshot);
  const launchesById = new Map(workingSnapshot.launches.map((l) => [l.id, l]));
  const assetsById = new Map(workingSnapshot.assets.map((a) => [a.id, a]));

  // Resolve target launch scope
  let targetLaunchIds: Id[];
  if (options?.targetLaunchIds && options.targetLaunchIds.length > 0) {
    const requested = new Set(options.targetLaunchIds);
    targetLaunchIds = workingSnapshot.launches
      .filter((l) => requested.has(l.id))
      .map((l) => l.id);
  } else if (slipNewlyBlockedIds && slipNewlyBlockedIds.length > 0) {
    targetLaunchIds = slipNewlyBlockedIds;
  } else {
    targetLaunchIds = workingSnapshot.launches
      .filter((l) => !summary.launchEvaluations[l.id].isCleared)
      .map((l) => l.id);
  }

  const initialBlockedLaunchIds = targetLaunchIds.filter(
    (id) => !summary.launchEvaluations[id].isCleared,
  );
  const initialMediaAtRiskUsd = initialBlockedLaunchIds.reduce(
    (sum, id) => sum + (launchesById.get(id)?.mediaBudgetUsd ?? 0),
    0,
  );

  // Phase B carve-out baseline
  const bestCarveOutPlan = computeCarveOutPlan(
    workingSnapshot,
    summary,
    initialBlockedLaunchIds,
    initialMediaAtRiskUsd,
    allowCarveOut,
  );

  if (initialBlockedLaunchIds.length === 0) {
    const noActionSwap: SwapPlanResult = {
      status: 'NO_ACTION_NEEDED',
      optimalityProven: true,
      exploredStates: 0,
      swaps: [],
      totalSwapCostUsd: 0,
      restoredLaunchIds: [],
      remainingBlockedLaunchIds: [],
      mediaProtectedUsd: 0,
      netSavingsUsd: 0,
      roiMultiple: null,
      summary: 'All target launches are already cleared; no asset swaps required.',
    };
    return {
      campaignId: workingSnapshot.campaignId,
      snapshotRevision: workingSnapshot.revision,
      targetLaunchIds,
      initialBlockedLaunchIds: [],
      initialMediaAtRiskUsd: 0,
      bestSwapPlan: noActionSwap,
      bestCarveOutPlan,
      recommendedStrategy: 'NO_ACTION_NEEDED',
      comparisonSummary: 'All target launches are cleared; no remediation required.',
    };
  }

  // Identify all blocking assets across target blocked launches (sorted deterministically)
  const blockingAssetSet = new Set<Id>();
  for (const launchId of initialBlockedLaunchIds) {
    for (const assetId of summary.launchEvaluations[launchId].blockedAssetIds) {
      blockingAssetSet.add(assetId);
    }
  }
  const blockingAssetIds = Array.from(blockingAssetSet).sort();

  // Previously cleared launches across the ENTIRE campaign (zero-regression guardrail!)
  const previouslyClearedLaunches = workingSnapshot.launches.filter(
    (l) => summary.launchEvaluations[l.id].isCleared,
  );
  const targetBlockedLaunches = initialBlockedLaunchIds.map((id) => launchesById.get(id)!);
  const m = targetBlockedLaunches.length;
  const k = blockingAssetIds.length;

  // For each target blocked launch j, which blocking asset indices i does it reference?
  const referencedVarIndicesByLaunch: number[][] = targetBlockedLaunches.map((launch) => {
    const ev = summary.launchEvaluations[launch.id];
    const indices: number[] = [];
    for (let i = 0; i < k; i++) {
      if (ev.referencedAssetIds.includes(blockingAssetIds[i])) {
        indices.push(i);
      }
    }
    return indices;
  });

  // Build non-dominated branch options for each blocking asset i
  const optionsByVar: BranchOption[][] = blockingAssetIds.map((fromAssetId) => {
    const fromAsset = assetsById.get(fromAssetId);

    // NO_SWAP option: clears target launch j iff fromAssetId was NOT blocking j
    const noSwapClears = targetBlockedLaunches.map(
      (launch) => !summary.launchEvaluations[launch.id].blockedAssetIds.includes(fromAssetId),
    );
    const noSwapOption: BranchOption = {
      candidate: null,
      costUsd: 0,
      isSwap: false,
      clearsTarget: noSwapClears,
      sortKey: '',
    };

    // Cleared launches that depend on fromAssetId (must remain cleared after any swap!)
    const guardedClearedLaunches = previouslyClearedLaunches.filter((l) =>
      summary.launchEvaluations[l.id].referencedAssetIds.includes(fromAssetId),
    );

    const eligible: BranchOption[] = [];
    for (const cand of workingSnapshot.assets) {
      if (cand.id === fromAssetId) continue;
      if (cand.releaseStatus !== 'SIGNED_VERIFIED') continue;

      const explicitlyReplaces = cand.replacesAssetIds?.includes(fromAssetId) ?? false;
      const roleCompatible =
        fromAsset !== undefined &&
        cand.kind === fromAsset.kind &&
        cand.roleTag === fromAsset.roleTag;
      if (!explicitlyReplaces && !roleCompatible) continue;

      if (maxBudgetUsd !== undefined && cand.replacementCostUsd > maxBudgetUsd) continue;

      // Zero-regression guardrail on all currently cleared launches
      let breaksClearedLaunch = false;
      for (const clearedLaunch of guardedClearedLaunches) {
        if (!doesAssetClearLaunch(workingSnapshot, clearedLaunch, cand)) {
          breaksClearedLaunch = true;
          break;
        }
      }
      if (breaksClearedLaunch) continue;

      // Check which target blocked launches this candidate clears
      const clearsTarget = targetBlockedLaunches.map((launch, j) => {
        const ev = summary.launchEvaluations[launch.id];
        if (!ev.referencedAssetIds.includes(fromAssetId)) {
          return true;
        }
        return doesAssetClearLaunch(workingSnapshot, launch, cand);
      });

      // Discard candidate if it does not improve clearance on ANY launch blocked by fromAssetId
      let helpsAtLeastOne = false;
      for (let j = 0; j < m; j++) {
        if (!noSwapClears[j] && clearsTarget[j]) {
          helpsAtLeastOne = true;
          break;
        }
      }
      if (!helpsAtLeastOne) continue;

      eligible.push({
        candidate: cand,
        costUsd: Math.max(0, cand.replacementCostUsd),
        isSwap: true,
        clearsTarget,
        sortKey: cand.id,
      });
    }

    // Sort candidates by (costUsd asc, id asc) and apply exact lossless dominance pruning:
    // If two candidates have the exact same clearsTarget vector, the cheaper (or lex-earlier) dominates.
    eligible.sort((a, b) => a.costUsd - b.costUsd || (a.sortKey < b.sortKey ? -1 : 1));
    const seenMasks = new Set<string>();
    const prunedCandidates: BranchOption[] = [];
    for (const opt of eligible) {
      const maskKey = opt.clearsTarget.map((c) => (c ? '1' : '0')).join('');
      if (seenMasks.has(maskKey)) continue;
      seenMasks.add(maskKey);
      prunedCandidates.push(opt);
    }

    // Try cheapest helpful swaps first so Branch-and-Bound finds a strong incumbent immediately
    return [...prunedCandidates, noSwapOption];
  });

  // Precompute whether each variable i has ANY option that clears launch j
  const varCanClearLaunch: boolean[][] = Array.from({ length: k }, (_, i) =>
    Array.from({ length: m }, (_, j) => optionsByVar[i].some((opt) => opt.clearsTarget[j])),
  );

  // Initial incumbent: NO_SWAP everywhere (0 launches restored)
  const initialChoices = optionsByVar.map((opts) => opts[opts.length - 1]);
  let best: SearchIncumbent = {
    mediaProtectedUsd: 0,
    restoredCount: 0,
    totalSwapCostUsd: 0,
    swapCount: 0,
    signature: '',
    chosenOptions: [...initialChoices],
    restoredFlags: new Array<boolean>(m).fill(false),
  };

  let exploredStates = 0;
  let hitExplorationCap = false;
  const currentChoices = new Array<BranchOption>(k);

  function dfs(
    depth: number,
    currentCost: number,
    currentSwapCount: number,
    stillAlive: boolean[],
  ): void {
    if (hitExplorationCap) return;
    exploredStates++;
    if (exploredStates > maxExploredStates) {
      hitExplorationCap = true;
      return;
    }

    if (maxBudgetUsd !== undefined && currentCost > maxBudgetUsd) {
      return;
    }

    if (depth === k) {
      let mediaProtectedUsd = 0;
      let restoredCount = 0;
      for (let j = 0; j < m; j++) {
        if (stillAlive[j]) {
          restoredCount++;
          mediaProtectedUsd += targetBlockedLaunches[j].mediaBudgetUsd;
        }
      }
      if (restoredCount === 0) return;

      const candidateIncumbent: SearchIncumbent = {
        mediaProtectedUsd,
        restoredCount,
        totalSwapCostUsd: currentCost,
        swapCount: currentSwapCount,
        signature: buildSwapSignature(blockingAssetIds, currentChoices),
        chosenOptions: [...currentChoices],
        restoredFlags: [...stillAlive],
      };

      if (isBetterIncumbent(candidateIncumbent, best)) {
        best = candidateIncumbent;
      }
      return;
    }

    // Admissible upper bound on achievable (mediaProtectedUsd, restoredCount)
    const potentiallyRestorable = new Array<boolean>(m).fill(false);
    let maxPossibleMedia = 0;
    let maxPossibleRestoredCount = 0;

    for (let j = 0; j < m; j++) {
      if (!stillAlive[j]) continue;
      let possible = true;
      for (const varIdx of referencedVarIndicesByLaunch[j]) {
        if (varIdx >= depth && !varCanClearLaunch[varIdx][j]) {
          possible = false;
          break;
        }
      }
      if (possible) {
        potentiallyRestorable[j] = true;
        maxPossibleRestoredCount++;
        maxPossibleMedia += targetBlockedLaunches[j].mediaBudgetUsd;
      }
    }

    if (maxPossibleRestoredCount === 0) return;
    if (maxPossibleMedia < best.mediaProtectedUsd) return;
    if (
      maxPossibleMedia === best.mediaProtectedUsd &&
      maxPossibleRestoredCount < best.restoredCount
    ) {
      return;
    }

    // Tight exact admissible cost & swap-count lower bound when tying best's (media, count):
    // Every launch in potentiallyRestorable MUST be restored simultaneously.
    if (
      best.restoredCount > 0 &&
      maxPossibleMedia === best.mediaProtectedUsd &&
      maxPossibleRestoredCount === best.restoredCount
    ) {
      let lbAdditionalCost = 0;
      let lbAdditionalSwaps = 0;
      for (let i = depth; i < k; i++) {
        let minVarCost = Number.POSITIVE_INFINITY;
        let minVarSwap = Number.POSITIVE_INFINITY;
        for (const opt of optionsByVar[i]) {
          let clearsAllRequired = true;
          for (let j = 0; j < m; j++) {
            if (
              potentiallyRestorable[j] &&
              referencedVarIndicesByLaunch[j].includes(i) &&
              !opt.clearsTarget[j]
            ) {
              clearsAllRequired = false;
              break;
            }
          }
          if (clearsAllRequired) {
            if (opt.costUsd < minVarCost) minVarCost = opt.costUsd;
            const sw = opt.isSwap ? 1 : 0;
            if (sw < minVarSwap) minVarSwap = sw;
          }
        }
        if (!Number.isFinite(minVarCost)) {
          return; // Impossible for variable i to simultaneously satisfy all required launches
        }
        lbAdditionalCost += minVarCost;
        lbAdditionalSwaps += minVarSwap;
      }

      if (maxBudgetUsd !== undefined && currentCost + lbAdditionalCost > maxBudgetUsd) {
        return;
      }
      if (currentCost + lbAdditionalCost > best.totalSwapCostUsd) {
        return;
      }
      if (
        currentCost + lbAdditionalCost === best.totalSwapCostUsd &&
        currentSwapCount + lbAdditionalSwaps > best.swapCount
      ) {
        return;
      }
    }

    // Branch on options for variable `depth`
    for (const opt of optionsByVar[depth]) {
      const nextCost = currentCost + opt.costUsd;
      if (maxBudgetUsd !== undefined && nextCost > maxBudgetUsd) {
        continue;
      }

      const nextAlive = new Array<boolean>(m);
      for (let j = 0; j < m; j++) {
        if (!stillAlive[j]) {
          nextAlive[j] = false;
        } else if (referencedVarIndicesByLaunch[j].includes(depth)) {
          nextAlive[j] = opt.clearsTarget[j];
        } else {
          nextAlive[j] = true;
        }
      }

      currentChoices[depth] = opt;
      dfs(depth + 1, nextCost, currentSwapCount + (opt.isSwap ? 1 : 0), nextAlive);
      if (hitExplorationCap) return;
    }
  }

  dfs(0, 0, 0, new Array<boolean>(m).fill(true));

  // Build final AssetSwapSpec[] and independently verify with full Solver 1
  const swaps: AssetSwapSpec[] = [];
  for (let i = 0; i < k; i++) {
    const opt = best.chosenOptions[i];
    if (!opt || !opt.candidate) continue;
    const fromAssetId = blockingAssetIds[i];
    const fromAsset = assetsById.get(fromAssetId);
    const toAsset = opt.candidate;
    const affectedDeliverableIds = workingSnapshot.deliverables
      .filter((d) => d.assetIds.includes(fromAssetId))
      .map((d) => d.id)
      .sort();
    const restoredForSwap = targetBlockedLaunches
      .filter(
        (l, j) =>
          best.restoredFlags[j] &&
          summary.launchEvaluations[l.id].blockedAssetIds.includes(fromAssetId),
      )
      .map((l) => l.id);

    swaps.push({
      fromAssetId,
      fromAssetCode: fromAsset?.code ?? fromAssetId,
      fromAssetName: fromAsset?.name ?? fromAssetId,
      toAssetId: toAsset.id,
      toAssetCode: toAsset.code,
      toAssetName: toAsset.name,
      swapCostUsd: opt.costUsd,
      affectedDeliverableIds,
      restoredLaunchIds: restoredForSwap,
    });
  }

  // Independent Solver 1 verification (belt-and-suspenders: guarantees zero false clearances!)
  let restoredLaunchIds: Id[] = [];
  let remainingBlockedLaunchIds: Id[] = [...initialBlockedLaunchIds];
  let mediaProtectedUsd = 0;

  if (swaps.length > 0) {
    const verifiedSnapshot = applyAssetSwapsToSnapshot(workingSnapshot, swaps);
    const verifiedSummary = evaluateCampaignClearance(verifiedSnapshot);
    restoredLaunchIds = initialBlockedLaunchIds.filter(
      (id) => verifiedSummary.launchEvaluations[id].isCleared,
    );
    remainingBlockedLaunchIds = initialBlockedLaunchIds.filter(
      (id) => !verifiedSummary.launchEvaluations[id].isCleared,
    );
    mediaProtectedUsd = restoredLaunchIds.reduce(
      (sum, id) => sum + (launchesById.get(id)?.mediaBudgetUsd ?? 0),
      0,
    );
  }

  const totalSwapCostUsd = swaps.reduce((sum, s) => sum + s.swapCostUsd, 0);
  const netSavingsUsd = mediaProtectedUsd - totalSwapCostUsd;
  const roiMultiple =
    totalSwapCostUsd > 0 && mediaProtectedUsd > 0
      ? Number((mediaProtectedUsd / totalSwapCostUsd).toFixed(2))
      : null;

  let swapStatus: SwapPlanResult['status'];
  const optimalityProven = !hitExplorationCap;
  if (restoredLaunchIds.length === 0) {
    swapStatus = 'INFEASIBLE';
  } else if (hitExplorationCap) {
    swapStatus = 'FEASIBLE_UNPROVEN';
  } else {
    swapStatus = 'OPTIMAL';
  }

  const swapChainText = swaps
    .map((s) => `${s.fromAssetCode} → ${s.toAssetCode} ($${s.swapCostUsd.toLocaleString('en-US')})`)
    .join(', ');

  const roiLabel =
    roiMultiple !== null ? `${Math.round(roiMultiple).toLocaleString('en-US')}× ROI` : '∞ ROI ($0 swap)';

  const swapSummaryText =
    swapStatus === 'INFEASIBLE'
      ? `No verified asset swap restores blocked target launches${maxBudgetUsd !== undefined ? ` within $${maxBudgetUsd.toLocaleString('en-US')} budget` : ''}.`
      : `${optimalityProven ? 'Proven optimal' : 'Feasible'} swap (${swapChainText}) restores ${restoredLaunchIds.length}/${initialBlockedLaunchIds.length} blocked launch${initialBlockedLaunchIds.length === 1 ? '' : 'es'}, protecting $${mediaProtectedUsd.toLocaleString('en-US')} for $${totalSwapCostUsd.toLocaleString('en-US')} (${roiLabel}).`;

  const bestSwapPlan: SwapPlanResult = {
    status: swapStatus,
    optimalityProven,
    exploredStates,
    swaps: restoredLaunchIds.length > 0 ? swaps : [],
    totalSwapCostUsd: restoredLaunchIds.length > 0 ? totalSwapCostUsd : 0,
    restoredLaunchIds,
    remainingBlockedLaunchIds,
    mediaProtectedUsd,
    netSavingsUsd: restoredLaunchIds.length > 0 ? netSavingsUsd : 0,
    roiMultiple: restoredLaunchIds.length > 0 ? roiMultiple : null,
    summary: swapSummaryText,
  };

  // Determine overall recommended strategy
  const hasMissingReleaseBlock = remainingBlockedLaunchIds.some((id) =>
    summary.launchEvaluations[id].violations.some((v) => v.kind === 'UNKNOWN_MISSING_RELEASE'),
  );

  let recommendedStrategy: RecommendedRemediationStrategy;
  if (bestSwapPlan.restoredLaunchIds.length === initialBlockedLaunchIds.length) {
    if (
      allowCarveOut &&
      bestCarveOutPlan.status === 'OPTIMAL' &&
      bestCarveOutPlan.totalMediaLossUsd < bestSwapPlan.totalSwapCostUsd
    ) {
      recommendedStrategy = 'TERRITORY_CARVE_OUT';
    } else {
      recommendedStrategy = 'ASSET_SWAP';
    }
  } else if (bestSwapPlan.restoredLaunchIds.length > 0) {
    recommendedStrategy = 'HYBRID';
  } else if (hasMissingReleaseBlock) {
    recommendedStrategy = 'RELEASE_VERIFICATION';
  } else if (allowCarveOut && bestCarveOutPlan.status === 'OPTIMAL') {
    recommendedStrategy = 'TERRITORY_CARVE_OUT';
  } else {
    recommendedStrategy = 'INFEASIBLE';
  }

  const comparisonSummary = buildComparisonSummary(
    recommendedStrategy,
    bestSwapPlan,
    bestCarveOutPlan,
    initialMediaAtRiskUsd,
  );

  return {
    campaignId: workingSnapshot.campaignId,
    snapshotRevision: workingSnapshot.revision,
    targetLaunchIds,
    initialBlockedLaunchIds,
    initialMediaAtRiskUsd,
    bestSwapPlan,
    bestCarveOutPlan,
    recommendedStrategy,
    comparisonSummary,
  };
}

function buildComparisonSummary(
  strategy: RecommendedRemediationStrategy,
  swapPlan: SwapPlanResult,
  carveOutPlan: CarveOutPlanResult,
  initialMediaAtRiskUsd: number,
): string {
  const fmt = (n: number) => `$${n.toLocaleString('en-US')}`;
  switch (strategy) {
    case 'NO_ACTION_NEEDED':
      return 'All target launches cleared; no remediation required.';
    case 'ASSET_SWAP': {
      const roiPart =
        swapPlan.roiMultiple !== null
          ? ` (${Math.round(swapPlan.roiMultiple).toLocaleString('en-US')}× ROI)`
          : ' ($0 cost)';
      return `ASSET_SWAP recommended: ${fmt(swapPlan.totalSwapCostUsd)} swap protects ${fmt(swapPlan.mediaProtectedUsd)}${roiPart} vs ${fmt(carveOutPlan.totalMediaLossUsd)} carve-out loss.`;
    }
    case 'TERRITORY_CARVE_OUT':
      return `TERRITORY_CARVE_OUT recommended: forfeiting ${fmt(carveOutPlan.totalMediaLossUsd)} preserves ${fmt(carveOutPlan.preservedMediaUsd)} of ${fmt(initialMediaAtRiskUsd)} at-risk spend at $0 swap cost.`;
    case 'HYBRID':
      return `HYBRID remediation recommended: ${fmt(swapPlan.totalSwapCostUsd)} swap restores ${swapPlan.restoredLaunchIds.length} launch(es) (${fmt(swapPlan.mediaProtectedUsd)}), with ${swapPlan.remainingBlockedLaunchIds.length} remaining launch(es) requiring release verification or carve-out.`;
    case 'RELEASE_VERIFICATION':
      return `RELEASE_VERIFICATION required: unsigned or pending talent/asset releases block ${fmt(initialMediaAtRiskUsd)} with no verified drop-in substitute.`;
    default:
      return `No feasible swap or carve-out available for ${fmt(initialMediaAtRiskUsd)} blocked media spend.`;
  }
}
