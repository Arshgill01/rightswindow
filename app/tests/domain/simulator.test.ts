import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  applyDateSlipToSnapshot,
  cloneCampaignSnapshot,
  createPresetCampaign,
  evaluateCampaignClearance,
  simulateDateSlip,
  simulateRevocation,
} from '../../src/domain/rightswindow';

describe('simulator (Solver 2 — Date-Slip Cascade & 4D Revocation Blast Radius)', () => {
  it('isolates anchor launch when cascadeDependents=false vs propagating when true', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');

    const isolated = simulateDateSlip(snapshot, {
      launchId: 'MKT-104',
      slipDays: 6,
      cascadeDependents: false,
    });
    assert.deepEqual(isolated.affectedLaunchIds, ['MKT-104']);
    assert.deepEqual(isolated.newlyBlockedLaunchIds, ['MKT-104']);
    assert.equal(isolated.newlyExposedMediaUsd, 400_000);

    const cascaded = simulateDateSlip(snapshot, {
      launchId: 'MKT-104',
      slipDays: 6,
      cascadeDependents: true,
    });
    assert.deepEqual(cascaded.affectedLaunchIds, ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106']);
    assert.equal(cascaded.newlyExposedMediaUsd, 1_400_000);
  });

  it('cascades transitively across multi-hop chains and stays cycle-safe on cyclic launch dependencies', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const cyclic = cloneCampaignSnapshot(snapshot);
    // Create MKT-104 -> MKT-103 -> MKT-105 -> MKT-106 -> MKT-104 (cycle!)
    cyclic.launches.find((l) => l.id === 'MKT-105')!.dependsOnLaunchIds = ['MKT-103'];
    cyclic.launches.find((l) => l.id === 'MKT-106')!.dependsOnLaunchIds = ['MKT-105'];
    cyclic.launches.find((l) => l.id === 'MKT-104')!.dependsOnLaunchIds = ['MKT-106'];

    const res = applyDateSlipToSnapshot(cyclic, 'MKT-104', 6, true);
    assert.deepEqual(res.affectedLaunchIds, ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106']);
    assert.equal(res.cascadedFromByLaunchId['MKT-104'], undefined);
    assert.equal(res.cascadedFromByLaunchId['MKT-103'], 'MKT-104');
    assert.equal(res.cascadedFromByLaunchId['MKT-105'], 'MKT-103');
    assert.equal(res.cascadedFromByLaunchId['MKT-106'], 'MKT-105');
  });

  it('supports negative slipDays pulling an expired launch back into clearance and 0-day no-op slips', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');

    // Zero slip is a pure no-op
    const noop = simulateDateSlip(snapshot, { launchId: 'MKT-104', slipDays: 0 });
    assert.equal(noop.newlyBlockedLaunchIds.length, 0);
    assert.equal(noop.newlyExposedMediaUsd, 0);

    // Slip +6d first to expire EMEA, then pull back -6d to restore!
    const slippedSnap = applyDateSlipToSnapshot(snapshot, 'MKT-104', 6, true).snapshot;
    assert.equal(evaluateCampaignClearance(slippedSnap).launchEvaluations['MKT-104'].isCleared, false);

    const pulledBack = simulateDateSlip(slippedSnap, {
      launchId: 'MKT-104',
      slipDays: -6,
      cascadeDependents: true,
    });
    assert.equal(pulledBack.newlyBlockedLaunchIds.length, 0);
    assert.ok(pulledBack.stillClearedLaunchIds.includes('MKT-104'));
    assert.ok(pulledBack.stillClearedLaunchIds.includes('MKT-103'));
    assert.equal(pulledBack.totalMediaAtRiskUsd, 1_500_000);
  });

  it('does not mutate the original snapshot during date-slip or revocation simulations', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const beforeJson = JSON.stringify(snapshot);
    simulateDateSlip(snapshot, { launchId: 'MKT-104', slipDays: 10 });
    simulateRevocation(snapshot, { assetId: 'AUD-12', revokeEntireAsset: true });
    assert.equal(JSON.stringify(snapshot), beforeJson);
  });

  it('performs exact 2D set-difference revocation without over-revoking unrelated territories or channels', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');

    // Revoke AUD-12 ONLY in (EU x PAID_SOCIAL):
    // - EU covers EU (MKT-105, MKT-106) and DACH (MKT-104) -> Paid Social blocked on MKT-104, MKT-105, MKT-106
    // - UK (MKT-103) and US (MKT-101) MUST remain CLEARED!
    // - MKT-106's EU x WEB cell MUST remain CLEARED (only EU x PAID_SOCIAL revoked)!
    const rev = simulateRevocation(snapshot, {
      assetId: 'AUD-12',
      revokedTerritories: ['EU'],
      revokedChannels: ['PAID_SOCIAL'],
      includeSwapPreview: true,
    });

    assert.deepEqual(rev.newlyBlockedLaunchIds, ['MKT-104', 'MKT-105', 'MKT-106']);
    assert.equal(rev.newlyExposedMediaUsd, 950_000); // $400K + $300K + $250K
    assert.ok(!rev.newlyBlockedLaunchIds.includes('MKT-101'));
    assert.ok(!rev.newlyBlockedLaunchIds.includes('MKT-103'));
    assert.equal(rev.recommendedSwapPlan?.bestSwapPlan.swaps[0].toAssetId, 'AUD-19');
    // Partial-slice carve-out preserves MKT-106 EU/WEB ($100K)
    assert.equal(rev.recommendedSwapPlan?.bestCarveOutPlan.preservedMediaUsd, 100_000);
    assert.equal(rev.recommendedSwapPlan?.bestCarveOutPlan.totalMediaLossUsd, 850_000);
  });

  it('handles effectiveFromIso partial-window revocation preserving pre-cutoff coverage', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');

    // Revoke AUD-12 in EMEA effective 2026-01-11:
    // - MKT-104 ends 2026-01-10 -> STILL CLEARED!
    // - MKT-103 (ends Jan 12), MKT-105 (ends Jan 12), MKT-106 (ends Jan 13) -> BLOCKED!
    // - MKT-101 (US) -> STILL CLEARED!
    const rev = simulateRevocation(snapshot, {
      assetId: 'AUD-12',
      revokedTerritories: ['UK', 'EU'],
      effectiveFromIso: '2026-01-11',
    });

    assert.deepEqual(rev.newlyBlockedLaunchIds, ['MKT-103', 'MKT-105', 'MKT-106']);
    assert.equal(rev.newlyExposedMediaUsd, 1_000_000); // $450K + $300K + $250K
  });

  it('simulates full license revocation (LICENSE_REVOKED) across all referencing launches', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const rev = simulateRevocation(snapshot, {
      assetId: 'AUD-12',
      revokeEntireAsset: true,
    });
    assert.deepEqual(rev.impactedDeliverableIds, ['VID-EMEA-CUTDOWN', 'VID-HERO-GLOBAL']);
    assert.deepEqual(rev.newlyBlockedLaunchIds, ['MKT-101', 'MKT-103', 'MKT-104', 'MKT-105', 'MKT-106']);
    assert.equal(rev.newlyExposedMediaUsd, 3_300_000);
    assert.equal(rev.totalMediaAtRiskUsd, 4_800_000);
    assert.ok(rev.launchDeltas.every((d) => d.afterState === 'LICENSE_REVOKED'));
    assert.equal(rev.recommendedSwapPlan?.bestSwapPlan.swaps[0].toAssetId, 'AUD-19');
  });

  it('simulates adding a hypothetical competitor exclusivity restriction via simulateRevocation', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const rev = simulateRevocation(snapshot, {
      assetId: 'AUD-12',
      addedExclusivity: {
        id: 'excl-sim-ai',
        category: 'AI_CLOUD',
        competitorName: 'HyperCloud Rival',
        territories: ['US'],
        channels: ['BROADCAST'],
        validFromIso: '2026-01-01',
        validUntilIso: '2026-02-01',
        clauseReference: 'Hypothetical Rider §9',
      },
    });
    assert.deepEqual(rev.newlyBlockedLaunchIds, ['MKT-101']);
    assert.equal(rev.newlyExposedMediaUsd, 1_900_000);
    assert.equal(rev.launchDeltas.find((d) => d.launchId === 'MKT-101')?.afterState, 'BLOCKED_EXCLUSIVITY');
  });

  it('throws clear errors on unknown launchId, unknown assetId, or non-integer slipDays', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    assert.throws(() => simulateDateSlip(snapshot, { launchId: 'UNKNOWN', slipDays: 3 }), /not found/);
    assert.throws(() => simulateDateSlip(snapshot, { launchId: 'MKT-104', slipDays: 2.5 }), /integer/);
    assert.throws(() => simulateRevocation(snapshot, { assetId: 'NO-SUCH-ASSET' }), /not found/);
  });
});
