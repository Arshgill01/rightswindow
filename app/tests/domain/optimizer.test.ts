import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  applyAssetSwapsToSnapshot,
  cloneCampaignSnapshot,
  computeMinCostSwap,
  createPresetCampaign,
  evaluateCampaignClearance,
} from '../../src/domain/rightswindow';
import type {
  AtomicRightsAsset,
  CampaignLaunch,
  CampaignSnapshot,
  Channel,
  CompositeDeliverable,
  Id,
  Territory,
} from '../../src/domain/rightswindow/types';

// Deterministic Mulberry32 PRNG for reproducible 500-graph property oracle testing
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSimpleSnapshot(): CampaignSnapshot {
  return {
    campaignId: 'camp-opt',
    name: 'Optimizer Unit Test',
    description: 'Exact B&B tests',
    projectKey: 'OPT',
    isExample: true,
    revision: 1,
    stamp: 'opt-1',
    referenceDateIso: '2026-01-05',
    brandCategories: ['AI_CLOUD'],
    assets: [
      {
        id: 'A-BAD',
        code: 'A-BAD',
        name: 'Expired Audio',
        kind: 'AUDIO_TRACK',
        roleTag: 'BED',
        licensor: 'L1',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'g-bad-us',
            territories: ['US'],
            channels: ['WEB'],
            validFromIso: '2026-01-01',
            validUntilIso: '2026-03-01',
          },
          {
            id: 'g-bad-dach',
            territories: ['DACH'],
            channels: ['PAID_SOCIAL'],
            validFromIso: '2026-01-01',
            validUntilIso: '2026-01-06',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
      },
      {
        id: 'B-REGRESS',
        code: 'B-REGRESS',
        name: 'Cheap DACH-Only Backup (breaks US!)',
        kind: 'AUDIO_TRACK',
        roleTag: 'BED',
        licensor: 'L2',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'g-reg',
            territories: ['DACH'],
            channels: ['PAID_SOCIAL'],
            validFromIso: '2026-01-01',
            validUntilIso: '2026-06-01',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 100,
      },
      {
        id: 'B-TIE-Z',
        code: 'B-TIE-Z',
        name: 'Global Backup Z',
        kind: 'AUDIO_TRACK',
        roleTag: 'BED',
        licensor: 'L3',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'g-z',
            territories: ['GLOBAL'],
            channels: ['WEB', 'PAID_SOCIAL'],
            validFromIso: '2026-01-01',
            validUntilIso: '2026-06-01',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 1_500,
      },
      {
        id: 'B-TIE-A',
        code: 'B-TIE-A',
        name: 'Global Backup A',
        kind: 'AUDIO_TRACK',
        roleTag: 'BED',
        licensor: 'L4',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [
          {
            id: 'g-a',
            territories: ['GLOBAL'],
            channels: ['WEB', 'PAID_SOCIAL'],
            validFromIso: '2026-01-01',
            validUntilIso: '2026-06-01',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 1_500,
      },
      {
        id: 'B-UNSIGNED',
        code: 'B-UNSIGNED',
        name: 'Free But Unsigned Backup',
        kind: 'AUDIO_TRACK',
        roleTag: 'BED',
        licensor: 'L5',
        releaseStatus: 'UNSIGNED',
        grants: [
          {
            id: 'g-u',
            territories: ['GLOBAL'],
            channels: ['WEB', 'PAID_SOCIAL'],
            validFromIso: '2026-01-01',
            validUntilIso: '2026-06-01',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
      },
    ],
    deliverables: [
      {
        id: 'D-1',
        code: 'D-1',
        name: 'Shared Deliverable',
        kind: 'HERO_VIDEO',
        assetIds: ['A-BAD'],
      },
    ],
    launches: [
      {
        id: 'L-US',
        launchCode: 'L-US',
        name: 'US Cleared Launch',
        regionLabel: 'US',
        territories: ['US'],
        channels: ['WEB'],
        windowStartIso: '2026-01-05',
        windowEndIso: '2026-01-20',
        mediaBudgetUsd: 1_000_000,
        deliverableIds: ['D-1'],
        dependsOnLaunchIds: [],
        competitorCategories: [],
      },
      {
        id: 'L-DACH',
        launchCode: 'L-DACH',
        name: 'DACH Blocked Launch',
        regionLabel: 'DACH',
        territories: ['DACH'],
        channels: ['PAID_SOCIAL'],
        windowStartIso: '2026-01-05',
        windowEndIso: '2026-01-20',
        mediaBudgetUsd: 500_000,
        deliverableIds: ['D-1'],
        dependsOnLaunchIds: [],
        competitorCategories: [],
      },
    ],
    updatedAtIso: '2026-01-05T10:00:00.000Z',
    updatedByAccountId: 'acct-1',
  };
}

describe('optimizer (Solver 3 — Exact Branch-and-Bound, Carve-Out & 500-Graph Brute-Force Oracle)', () => {
  it('enforces zero-regression guardrail, ignores unsigned backups, and breaks ties lexicographically', () => {
    const snap = makeSimpleSnapshot();
    const plan = computeMinCostSwap(snap);

    assert.equal(plan.bestSwapPlan.status, 'OPTIMAL');
    assert.equal(plan.bestSwapPlan.optimalityProven, true);
    // Must reject B-UNSIGNED (fail-closed) and B-REGRESS ($100 breaks cleared L-US!)
    // Between B-TIE-Z ($1,500) and B-TIE-A ($1,500), deterministic lex tie-break selects B-TIE-A!
    assert.equal(plan.bestSwapPlan.swaps.length, 1);
    assert.equal(plan.bestSwapPlan.swaps[0].toAssetId, 'B-TIE-A');
    assert.equal(plan.bestSwapPlan.totalSwapCostUsd, 1_500);
    assert.equal(plan.bestSwapPlan.mediaProtectedUsd, 500_000);

    const applied = applyAssetSwapsToSnapshot(snap, plan.bestSwapPlan.swaps);
    const after = evaluateCampaignClearance(applied);
    assert.equal(after.clearedLaunchCount, 2);
  });

  it('enforces maxBudgetUsd cap cleanly and returns INFEASIBLE when no swap fits within budget', () => {
    const snap = makeSimpleSnapshot();
    const blocked = computeMinCostSwap(snap, { maxBudgetUsd: 1_000 });
    assert.equal(blocked.bestSwapPlan.status, 'INFEASIBLE');
    assert.equal(blocked.bestSwapPlan.optimalityProven, true);
    assert.equal(blocked.bestSwapPlan.swaps.length, 0);

    const exact = computeMinCostSwap(snap, { maxBudgetUsd: 1_500 });
    assert.equal(exact.bestSwapPlan.status, 'OPTIMAL');
    assert.equal(exact.bestSwapPlan.totalSwapCostUsd, 1_500);
  });

  it('returns NO_ACTION_NEEDED when all target launches are already cleared', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const plan = computeMinCostSwap(snapshot, { targetLaunchIds: ['MKT-101', 'MKT-104'] });
    assert.equal(plan.bestSwapPlan.status, 'NO_ACTION_NEEDED');
    assert.equal(plan.bestSwapPlan.optimalityProven, true);
    assert.equal(plan.bestCarveOutPlan.status, 'NO_ACTION_NEEDED');
    assert.equal(plan.recommendedStrategy, 'NO_ACTION_NEEDED');
  });

  it('recommends TERRITORY_CARVE_OUT when carving out a small blocked slice loses less than an expensive swap', () => {
    const snap = makeSimpleSnapshot();
    // Make DACH launch have 2 slices: PAID_SOCIAL ($500) blocked + WEB ($499,500) cleared, while swap costs $1,500
    snap.assets[0].grants.push({
      id: 'g-dach-web',
      territories: ['DACH'],
      channels: ['WEB'],
      validFromIso: '2026-01-01',
      validUntilIso: '2026-06-01',
    });
    snap.launches[1].channels = ['WEB', 'PAID_SOCIAL'];
    snap.launches[1].sliceBudgets = [
      { territory: 'DACH', channel: 'WEB', mediaBudgetUsd: 499_500 },
      { territory: 'DACH', channel: 'PAID_SOCIAL', mediaBudgetUsd: 500 },
    ];

    const plan = computeMinCostSwap(snap);
    assert.equal(plan.bestSwapPlan.totalSwapCostUsd, 1_500);
    assert.equal(plan.bestCarveOutPlan.totalMediaLossUsd, 500);
    assert.equal(plan.bestCarveOutPlan.preservedMediaUsd, 499_500);
    assert.equal(plan.recommendedStrategy, 'TERRITORY_CARVE_OUT');
  });

  it('recommends HYBRID when swap restores a subset of blocked launches and another requires release verification', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const plan = computeMinCostSwap(snapshot, {
      slipOverlay: { launchId: 'MKT-104', slipDays: 6, cascadeDependents: true },
      targetLaunchIds: ['MKT-102', 'MKT-103', 'MKT-104', 'MKT-105', 'MKT-106'],
    });
    assert.equal(plan.bestSwapPlan.status, 'OPTIMAL');
    assert.equal(plan.bestSwapPlan.optimalityProven, true);
    assert.deepEqual(plan.bestSwapPlan.restoredLaunchIds, ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106']);
    assert.deepEqual(plan.bestSwapPlan.remainingBlockedLaunchIds, ['MKT-102']);
    assert.equal(plan.bestSwapPlan.totalSwapCostUsd, 1_200);
    assert.equal(plan.recommendedStrategy, 'HYBRID');
  });

  it('fails closed to FEASIBLE_UNPROVEN or INFEASIBLE (optimalityProven: false) when maxExploredStates cap is hit', () => {
    const { snapshot } = createPresetCampaign('summer-brand-rebrand');
    const capped = computeMinCostSwap(snapshot, { maxExploredStates: 2 });
    assert.equal(capped.bestSwapPlan.optimalityProven, false);
    assert.ok(
      capped.bestSwapPlan.status === 'FEASIBLE_UNPROVEN' ||
        capped.bestSwapPlan.status === 'INFEASIBLE',
    );
  });

  it('supports slipOverlay without mutating the input snapshot', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const original = JSON.stringify(snapshot);
    const plan = computeMinCostSwap(snapshot, {
      slipOverlay: { launchId: 'MKT-104', slipDays: 6, cascadeDependents: true },
    });
    assert.equal(plan.bestSwapPlan.swaps[0].toAssetId, 'AUD-19');
    assert.equal(plan.bestSwapPlan.totalSwapCostUsd, 1_200);
    assert.equal(plan.bestSwapPlan.mediaProtectedUsd, 1_400_000);
    assert.equal(JSON.stringify(snapshot), original);
  });

  it('disables carve-out cleanly when allowCarveOut=false', () => {
    const snap = makeSimpleSnapshot();
    const plan = computeMinCostSwap(snap, { allowCarveOut: false });
    assert.equal(plan.bestCarveOutPlan.status, 'INFEASIBLE');
    assert.equal(plan.bestCarveOutPlan.slices.length, 0);
  });

  it('matches an independent exhaustive brute-force enumeration oracle across 500 seeded random 4D graphs (100% optimality & zero false clearances)', () => {
    const rand = mulberry32(20260401);
    const territoriesPool: Territory[] = ['US', 'UK', 'EU', 'DACH', 'APAC'];
    const channelsPool: Channel[] = ['WEB', 'PAID_SOCIAL', 'BROADCAST'];
    const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];

    let checkedOptimalCases = 0;
    let checkedInfeasibleCases = 0;

    for (let trial = 0; trial < 500; trial++) {
      const numSlots = 2 + Math.floor(rand() * 2); // 2 or 3 asset slots
      const numLaunches = 2 + Math.floor(rand() * 3); // 2..4 launches
      const assets: AtomicRightsAsset[] = [];

      // Create primary assets A0..A{numSlots-1} and 2..3 candidate backups per slot
      for (let s = 0; s < numSlots; s++) {
        const roleTag = `ROLE_${s}`;
        const primaryTerrs: Territory[] = rand() < 0.5 ? [pick(territoriesPool)] : ['EU'];
        const primaryChans: Channel[] = [pick(channelsPool)];
        const primaryExpired = rand() < 0.65;

        assets.push({
          id: `P${s}`,
          code: `P${s}`,
          name: `Primary ${s}`,
          kind: 'AUDIO_TRACK',
          roleTag,
          licensor: 'L',
          releaseStatus: rand() < 0.15 ? 'UNSIGNED' : 'SIGNED_VERIFIED',
          grants: [
            {
              id: `gp-${s}`,
              territories: primaryTerrs,
              excludedTerritories: rand() < 0.25 && primaryTerrs.includes('EU') ? ['DACH'] : undefined,
              channels: primaryChans,
              validFromIso: '2026-01-01',
              validUntilIso: primaryExpired ? '2026-01-08' : '2026-01-31',
            },
          ],
          exclusivityRestrictions: [],
          replacementCostUsd: 0,
        });

        const numBackups = 2 + Math.floor(rand() * 2); // 2 or 3 backups
        for (let b = 0; b < numBackups; b++) {
          const isGlobal = rand() < 0.45;
          const bTerrs: Territory[] = isGlobal
            ? ['GLOBAL']
            : Array.from(new Set([pick(territoriesPool), pick(territoriesPool)]));
          const bChans: Channel[] =
            rand() < 0.5
              ? ['WEB', 'PAID_SOCIAL', 'BROADCAST']
              : Array.from(new Set([pick(channelsPool), pick(channelsPool)]));
          const cost = Math.floor(rand() * 8) * 250; // $0..$1,750

          assets.push({
            id: `B${s}_${b}`,
            code: `B${s}_${b}`,
            name: `Backup ${s}_${b}`,
            kind: 'AUDIO_TRACK',
            roleTag,
            licensor: 'L',
            releaseStatus: rand() < 0.12 ? 'PENDING_LEGAL' : 'SIGNED_VERIFIED',
            grants: [
              {
                id: `gb-${s}-${b}`,
                territories: bTerrs,
                excludedTerritories: isGlobal && rand() < 0.2 ? ['APAC'] : undefined,
                channels: bChans,
                validFromIso: '2026-01-01',
                validUntilIso: rand() < 0.2 ? '2026-01-10' : '2026-03-31',
              },
            ],
            exclusivityRestrictions:
              rand() < 0.15
                ? [
                    {
                      id: `ex-${s}-${b}`,
                      category: 'AUTOMOTIVE',
                      competitorName: 'RivalAuto',
                      territories: [pick(territoriesPool)],
                      channels: [pick(channelsPool)],
                      validFromIso: '2026-01-01',
                      validUntilIso: '2026-02-01',
                      clauseReference: 'R1',
                    },
                  ]
                : [],
            replacementCostUsd: cost,
            isBackupPoolAsset: true,
          });
        }
      }

      const deliverables: CompositeDeliverable[] = [];
      const launches: CampaignLaunch[] = [];

      for (let l = 0; l < numLaunches; l++) {
        // Pick 1..numSlots primary assets for this launch
        const usedAssets: Id[] = [];
        for (let s = 0; s < numSlots; s++) {
          if (rand() < 0.65 || (s === numSlots - 1 && usedAssets.length === 0)) {
            usedAssets.push(`P${s}`);
          }
        }
        deliverables.push({
          id: `D${l}`,
          code: `D${l}`,
          name: `Deliv ${l}`,
          kind: 'HERO_VIDEO',
          assetIds: usedAssets,
        });
        launches.push({
          id: `L${l}`,
          launchCode: `L${l}`,
          name: `Launch ${l}`,
          regionLabel: `R${l}`,
          territories: [pick(territoriesPool)],
          channels: [pick(channelsPool)],
          windowStartIso: '2026-01-05',
          windowEndIso: '2026-01-15',
          mediaBudgetUsd: (1 + Math.floor(rand() * 5)) * 100_000,
          deliverableIds: [`D${l}`],
          dependsOnLaunchIds: [],
          competitorCategories: rand() < 0.3 ? ['AUTOMOTIVE'] : [],
        });
      }

      const snap: CampaignSnapshot = {
        campaignId: `rand-${trial}`,
        name: `Rand ${trial}`,
        description: 'Oracle test',
        projectKey: 'RND',
        isExample: true,
        revision: 1,
        stamp: `st-${trial}`,
        referenceDateIso: '2026-01-05',
        brandCategories: ['AI_CLOUD'],
        assets,
        deliverables,
        launches,
        updatedAtIso: '2026-01-05T00:00:00.000Z',
        updatedByAccountId: 'oracle',
      };

      const maxBudgetUsd = rand() < 0.35 ? (1 + Math.floor(rand() * 6)) * 500 : undefined;
      const beforeSummary = evaluateCampaignClearance(snap);
      const initialBlockedIds = snap.launches
        .filter((l) => !beforeSummary.launchEvaluations[l.id].isCleared)
        .map((l) => l.id);
      const initialClearedIds = snap.launches
        .filter((l) => beforeSummary.launchEvaluations[l.id].isCleared)
        .map((l) => l.id);

      const solverPlan = computeMinCostSwap(snap, { maxBudgetUsd });

      if (initialBlockedIds.length === 0) {
        assert.equal(solverPlan.bestSwapPlan.status, 'NO_ACTION_NEEDED');
        continue;
      }

      // Independent brute-force enumeration over ALL possible swap assignments for blocking assets
      const blockingAssetIds = Array.from(
        new Set(initialBlockedIds.flatMap((id) => beforeSummary.launchEvaluations[id].blockedAssetIds)),
      ).sort();

      const candidatesPerSlot = blockingAssetIds.map((fromId) => {
        const fromAsset = snap.assets.find((a) => a.id === fromId)!;
        const cands = snap.assets
          .filter(
            (c) =>
              c.id !== fromId &&
              c.releaseStatus === 'SIGNED_VERIFIED' &&
              c.kind === fromAsset.kind &&
              c.roleTag === fromAsset.roleTag,
          )
          .sort((a, b) => a.id.localeCompare(b.id));
        return [null, ...cands] as Array<AtomicRightsAsset | null>;
      });

      interface OracleBest {
        mediaProtectedUsd: number;
        restoredCount: number;
        totalSwapCostUsd: number;
        swapCount: number;
        signature: string;
      }

      let oracleBest: OracleBest | null = null;
      const pickedChoices = new Array<AtomicRightsAsset | null>(blockingAssetIds.length);

      const enumerate = (idx: number): void => {
        if (idx === blockingAssetIds.length) {
          const swaps: Array<{ fromAssetId: Id; toAssetId: Id; cost: number }> = [];
          let totalCost = 0;
          for (let i = 0; i < blockingAssetIds.length; i++) {
            const c = pickedChoices[i];
            if (c) {
              swaps.push({ fromAssetId: blockingAssetIds[i], toAssetId: c.id, cost: c.replacementCostUsd });
              totalCost += c.replacementCostUsd;
            }
          }
          if (maxBudgetUsd !== undefined && totalCost > maxBudgetUsd) return;

          const mutated = applyAssetSwapsToSnapshot(snap, swaps);
          const ev = evaluateCampaignClearance(mutated);

          // Zero regressions allowed on initially cleared launches
          for (const clrId of initialClearedIds) {
            if (!ev.launchEvaluations[clrId].isCleared) return;
          }

          let restoredCount = 0;
          let mediaProtectedUsd = 0;
          for (const blkId of initialBlockedIds) {
            if (ev.launchEvaluations[blkId].isCleared) {
              restoredCount++;
              mediaProtectedUsd += snap.launches.find((l) => l.id === blkId)!.mediaBudgetUsd;
            }
          }
          if (restoredCount === 0) return;

          const candidate: OracleBest = {
            mediaProtectedUsd,
            restoredCount,
            totalSwapCostUsd: totalCost,
            swapCount: swaps.length,
            signature: swaps.map((s) => `${s.fromAssetId}->${s.toAssetId}`).join(','),
          };

          if (
            !oracleBest ||
            candidate.mediaProtectedUsd > oracleBest.mediaProtectedUsd ||
            (candidate.mediaProtectedUsd === oracleBest.mediaProtectedUsd &&
              (candidate.restoredCount > oracleBest.restoredCount ||
                (candidate.restoredCount === oracleBest.restoredCount &&
                  (candidate.totalSwapCostUsd < oracleBest.totalSwapCostUsd ||
                    (candidate.totalSwapCostUsd === oracleBest.totalSwapCostUsd &&
                      (candidate.swapCount < oracleBest.swapCount ||
                        (candidate.swapCount === oracleBest.swapCount &&
                          candidate.signature < oracleBest.signature)))))))
          ) {
            oracleBest = candidate;
          }
          return;
        }

        for (const opt of candidatesPerSlot[idx]) {
          pickedChoices[idx] = opt;
          enumerate(idx + 1);
        }
      };

      enumerate(0);

      assert.equal(solverPlan.bestSwapPlan.optimalityProven, true, `Trial ${trial} must prove optimality`);

      if (oracleBest === null) {
        checkedInfeasibleCases++;
        assert.equal(
          solverPlan.bestSwapPlan.status,
          'INFEASIBLE',
          `Trial ${trial}: expected INFEASIBLE`,
        );
      } else {
        checkedOptimalCases++;
        const expected = oracleBest as OracleBest;
        assert.equal(solverPlan.bestSwapPlan.status, 'OPTIMAL', `Trial ${trial}: expected OPTIMAL`);
        assert.equal(
          solverPlan.bestSwapPlan.mediaProtectedUsd,
          expected.mediaProtectedUsd,
          `Trial ${trial}: mediaProtectedUsd mismatch`,
        );
        assert.equal(
          solverPlan.bestSwapPlan.restoredLaunchIds.length,
          expected.restoredCount,
          `Trial ${trial}: restoredCount mismatch`,
        );
        assert.equal(
          solverPlan.bestSwapPlan.totalSwapCostUsd,
          expected.totalSwapCostUsd,
          `Trial ${trial}: totalSwapCostUsd mismatch`,
        );
        assert.equal(
          solverPlan.bestSwapPlan.swaps.length,
          expected.swapCount,
          `Trial ${trial}: swapCount mismatch`,
        );
        const actualSig = solverPlan.bestSwapPlan.swaps
          .map((s) => `${s.fromAssetId}->${s.toAssetId}`)
          .join(',');
        assert.equal(actualSig, expected.signature, `Trial ${trial}: deterministic tie-break signature mismatch`);

        // Independent zero-false-clearance & zero-regression check via Solver 1
        const appliedSnap = applyAssetSwapsToSnapshot(snap, solverPlan.bestSwapPlan.swaps);
        const appliedEval = evaluateCampaignClearance(appliedSnap);
        for (const clrId of initialClearedIds) {
          assert.equal(appliedEval.launchEvaluations[clrId].isCleared, true, `Trial ${trial}: regression on ${clrId}`);
        }
        for (const restId of solverPlan.bestSwapPlan.restoredLaunchIds) {
          assert.equal(appliedEval.launchEvaluations[restId].isCleared, true, `Trial ${trial}: false clearance on ${restId}`);
        }
      }
    }

    assert.ok(checkedOptimalCases > 200, `Expected >200 optimal trials, saw ${checkedOptimalCases}`);
    assert.ok(checkedInfeasibleCases > 20, `Expected >20 infeasible trials, saw ${checkedInfeasibleCases}`);
  });
});
