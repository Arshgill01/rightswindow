import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  applyAssetSwapsToSnapshot,
  auditRightsRider,
  buildReplayFrame,
  cloneCampaignSnapshot,
  computeMinCostSwap,
  createPresetCampaign,
  evaluateCampaignClearance,
  listPresetCatalog,
  simulateDateSlip,
  verifyAuditChain,
  verifyClearanceCertificate,
} from '../../src/domain/rightswindow';

describe('presets (Hero Q1 Global Launch, Summer Brand Rebrand & Holiday Broadcast Oracles)', () => {
  it('exposes all 3 presets in catalog with exact target budgets ($4.8M, $2.1M, $3.2M)', () => {
    const catalog = listPresetCatalog();
    assert.equal(catalog.length, 3);
    const byId = Object.fromEntries(catalog.map((c) => [c.presetId, c]));
    assert.equal(byId['q1-global-launch'].totalMediaBudgetUsd, 4_800_000);
    assert.equal(byId['summer-brand-rebrand'].totalMediaBudgetUsd, 2_100_000);
    assert.equal(byId['holiday-broadcast'].totalMediaBudgetUsd, 3_200_000);
  });

  it('q1-global-launch matches exact $4.8M budget, 6 launches, 4 deliverables, 10 assets & initial clearance states', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    assert.equal(snapshot.launches.length, 6);
    assert.equal(snapshot.deliverables.length, 4);
    assert.equal(snapshot.assets.length, 10);

    const summary = evaluateCampaignClearance(snapshot);
    assert.equal(summary.totalMediaBudgetUsd, 4_800_000);
    assert.equal(summary.clearedLaunchCount, 5);
    assert.equal(summary.blockedLaunchCount, 1);
    assert.equal(summary.expiringSoonLaunchCount, 4);
    assert.equal(summary.mediaAtRiskUsd, 1_500_000);
    assert.equal(summary.protectedMediaUsd, 3_300_000);
    assert.equal(summary.hasAnyExclusivityClash, true);

    // MKT-101 US Hero -> CLEARED
    const mkt101 = summary.launchEvaluations['MKT-101'];
    assert.equal(mkt101.isCleared, true);
    assert.equal(mkt101.clearanceState, 'CLEARED');
    assert.equal(mkt101.mediaBudgetUsd, 1_900_000);

    // MKT-102 APAC -> FAIL-CLOSED BLOCKED on unsigned VO-04 + LOGO-07 AUTOMOTIVE exclusivity!
    const mkt102 = summary.launchEvaluations['MKT-102'];
    assert.equal(mkt102.isCleared, false);
    assert.equal(mkt102.clearanceState, 'UNKNOWN_MISSING_RELEASE');
    assert.equal(mkt102.hasExclusivityClash, true);
    assert.deepEqual(mkt102.blockedAssetIds, ['LOGO-07', 'VO-04']);
    assert.equal(mkt102.mediaAtRiskUsd, 1_500_000);
    assert.ok(mkt102.violations.some((v) => v.assetId === 'VO-04' && v.kind === 'UNKNOWN_MISSING_RELEASE'));
    assert.ok(mkt102.violations.some((v) => v.assetId === 'LOGO-07' && v.kind === 'EXCLUSIVITY_CLASH' && v.competitorCategory === 'AUTOMOTIVE'));

    // MKT-103..106 EMEA -> EXPIRING_SOON with exact 2d, 4d, 2d, 1d headroom before AUD-12 Jan 14
    assert.equal(summary.launchEvaluations['MKT-103'].clearanceState, 'EXPIRING_SOON');
    assert.equal(summary.launchEvaluations['MKT-103'].headroomDays, 2);
    assert.equal(summary.launchEvaluations['MKT-104'].clearanceState, 'EXPIRING_SOON');
    assert.equal(summary.launchEvaluations['MKT-104'].headroomDays, 4);
    assert.equal(summary.launchEvaluations['MKT-105'].clearanceState, 'EXPIRING_SOON');
    assert.equal(summary.launchEvaluations['MKT-105'].headroomDays, 2);
    assert.equal(summary.launchEvaluations['MKT-106'].clearanceState, 'EXPIRING_SOON');
    assert.equal(summary.launchEvaluations['MKT-106'].headroomDays, 1);
  });

  it('q1-global-launch hero oracle: MKT-104 +6d slip snaps AUD-12 Jan 14 tripwire exposing $1.4M across 4 EMEA launches & optimal $1,200 AUD-19 swap (1,167x ROI)', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const sim = simulateDateSlip(snapshot, {
      launchId: 'MKT-104',
      slipDays: 6,
      cascadeDependents: true,
      includeSwapPreview: true,
    });

    assert.deepEqual(sim.affectedLaunchIds, ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106']);
    assert.deepEqual(sim.newlyBlockedLaunchIds, ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106']);
    assert.deepEqual(sim.alreadyBlockedLaunchIds, ['MKT-102']);
    assert.deepEqual(sim.stillClearedLaunchIds, ['MKT-101']);
    assert.equal(sim.newlyExposedMediaUsd, 1_400_000);
    assert.equal(sim.totalMediaAtRiskUsd, 2_900_000);

    // AUD-12 tripwire hit
    assert.equal(sim.tripwireAssets.length, 1);
    assert.equal(sim.tripwireAssets[0].assetId, 'AUD-12');
    assert.equal(sim.tripwireAssets[0].expiryIso, '2026-01-14');
    assert.equal(sim.tripwireAssets[0].exposedMediaUsd, 1_400_000);
    assert.equal(sim.tripwireAssets[0].primaryViolationKind, 'WINDOW_EXPIRED');
    assert.equal(sim.tripwireAssets[0].witnessPath, 'MKT-104 → VID-EMEA-CUTDOWN → AUD-12');

    // Exact Branch-and-Bound optimal swap oracle
    const plan = sim.recommendedSwapPlan;
    assert.ok(plan);
    assert.equal(plan.recommendedStrategy, 'ASSET_SWAP');
    assert.equal(plan.bestSwapPlan.status, 'OPTIMAL');
    assert.equal(plan.bestSwapPlan.optimalityProven, true);
    assert.equal(plan.bestSwapPlan.swaps.length, 1);
    assert.equal(plan.bestSwapPlan.swaps[0].fromAssetId, 'AUD-12');
    assert.equal(plan.bestSwapPlan.swaps[0].toAssetId, 'AUD-19');
    assert.equal(plan.bestSwapPlan.totalSwapCostUsd, 1_200);
    assert.equal(plan.bestSwapPlan.mediaProtectedUsd, 1_400_000);
    assert.equal(plan.bestSwapPlan.netSavingsUsd, 1_398_800);
    assert.equal(Math.round(plan.bestSwapPlan.roiMultiple!), 1_167);
    assert.deepEqual(plan.bestSwapPlan.restoredLaunchIds, ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106']);
    assert.equal(plan.bestSwapPlan.remainingBlockedLaunchIds.length, 0);

    // Phase B Carve-Out comparison ($1,200 swap vs $1,400,000 carve-out)
    assert.equal(plan.bestCarveOutPlan.status, 'OPTIMAL');
    assert.equal(plan.bestCarveOutPlan.totalMediaLossUsd, 1_400_000);
    assert.equal(plan.bestCarveOutPlan.preservedMediaUsd, 0);
  });

  it('q1-global-launch: applying AUD-12 -> AUD-19 restores all 4 slipped EMEA launches and keeps MKT-101 cleared', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const swapped = applyAssetSwapsToSnapshot(snapshot, [
      { fromAssetId: 'AUD-12', toAssetId: 'AUD-19' },
    ]);
    const simAfterSwap = simulateDateSlip(swapped, {
      launchId: 'MKT-104',
      slipDays: 6,
      cascadeDependents: true,
    });
    assert.equal(simAfterSwap.newlyBlockedLaunchIds.length, 0);
    assert.equal(simAfterSwap.newlyExposedMediaUsd, 0);
    assert.ok(simAfterSwap.stillClearedLaunchIds.includes('MKT-101'));
    assert.ok(simAfterSwap.stillClearedLaunchIds.includes('MKT-104'));
  });

  it('q1-global-launch: verifying VO-04 release + swapping LOGO-07 -> LOGO-11 ($0) clears MKT-102 ($1.5M) to 100% campaign clearance', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');

    // Before signing VO-04, swap-only plan flags RELEASE_VERIFICATION
    const beforeVerify = computeMinCostSwap(snapshot, { targetLaunchIds: ['MKT-102'] });
    assert.equal(beforeVerify.recommendedStrategy, 'RELEASE_VERIFICATION');

    // Legal signs VO-04 release
    const signed = cloneCampaignSnapshot(snapshot);
    const vo04 = signed.assets.find((a) => a.id === 'VO-04')!;
    vo04.releaseStatus = 'SIGNED_VERIFIED';

    // Now MKT-102 is blocked ONLY by LOGO-07 AUTOMOTIVE exclusivity
    const midSummary = evaluateCampaignClearance(signed);
    assert.equal(midSummary.launchEvaluations['MKT-102'].clearanceState, 'BLOCKED_EXCLUSIVITY');
    assert.deepEqual(midSummary.launchEvaluations['MKT-102'].blockedAssetIds, ['LOGO-07']);

    // Optimizer proves $0 LOGO-07 -> LOGO-11 swap restores MKT-102 ($1.5M)
    const swapPlan = computeMinCostSwap(signed, { targetLaunchIds: ['MKT-102'] });
    assert.equal(swapPlan.bestSwapPlan.status, 'OPTIMAL');
    assert.equal(swapPlan.bestSwapPlan.totalSwapCostUsd, 0);
    assert.equal(swapPlan.bestSwapPlan.swaps[0].fromAssetId, 'LOGO-07');
    assert.equal(swapPlan.bestSwapPlan.swaps[0].toAssetId, 'LOGO-11');
    assert.equal(swapPlan.bestSwapPlan.mediaProtectedUsd, 1_500_000);

    const allCleared = applyAssetSwapsToSnapshot(signed, swapPlan.bestSwapPlan.swaps);
    const finalSummary = evaluateCampaignClearance(allCleared);
    assert.equal(finalSummary.clearedLaunchCount, 6);
    assert.equal(finalSummary.blockedLaunchCount, 0);
    assert.equal(finalSummary.protectedMediaUsd, 4_800_000);
    assert.equal(finalSummary.mediaAtRiskUsd, 0);
  });

  it('q1-global-launch seeds a realistic 3-paragraph agency amendment email on MKT-104 that audits cleanly via Solver 4', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const mkt104 = snapshot.launches.find((l) => l.id === 'MKT-104')!;
    assert.ok(mkt104.seededAgencyRiderText);
    const paragraphs = mkt104.seededAgencyRiderText!.split('\n\n').filter((p) => !p.startsWith('From:'));
    assert.ok(paragraphs.length >= 3);
    assert.ok(mkt104.seededAgencyRiderText!.includes('AUD-12'));
    assert.ok(mkt104.seededAgencyRiderText!.includes('AUD-19'));
    assert.ok(mkt104.seededAgencyRiderText!.includes('VO-04'));

    const audit = auditRightsRider(snapshot, {
      launchKeyOrId: 'MKT-104',
      riderSourceText: mkt104.seededAgencyRiderText!,
      amendments: [
        {
          id: 'clause-1',
          kind: 'RESTRICT_WINDOW',
          clauseText: 'AUD-12 EMEA Paid Social & Web strictly capped at 2026-01-14.',
          assetId: 'AUD-12',
          territories: ['UK', 'EU'],
          channels: ['PAID_SOCIAL', 'WEB'],
          newValidUntilIso: '2026-01-14',
        },
        {
          id: 'clause-2',
          kind: 'SLIP_LAUNCH_DATE',
          clauseText: 'MKT-104 slips +6 days due to German subtitle QA.',
          launchId: 'MKT-104',
          slipDays: 6,
        },
      ],
    });
    assert.equal(audit.validClauseCount, 2);
    assert.equal(audit.unparsedOrInvalidClauseCount, 0);
    assert.deepEqual(audit.newlyBlockedLaunchIds, ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106']);
    assert.equal(audit.deltaMediaAtRiskUsd, 1_400_000);
    assert.equal(audit.recommendedSwapPlan?.bestSwapPlan.swaps[0].toAssetId, 'AUD-19');
  });

  it('summer-brand-rebrand ($2.1M) resolves dual exclusivity clashes via exact multi-asset Branch-and-Bound swap', () => {
    const { snapshot } = createPresetCampaign('summer-brand-rebrand');
    const summary = evaluateCampaignClearance(snapshot);
    assert.equal(summary.totalMediaBudgetUsd, 2_100_000);
    assert.equal(summary.clearedLaunchCount, 2); // BRD-201, BRD-203
    assert.equal(summary.blockedLaunchCount, 2); // BRD-202, BRD-204
    assert.equal(summary.mediaAtRiskUsd, 900_000);
    assert.equal(summary.launchEvaluations['BRD-202'].clearanceState, 'BLOCKED_EXCLUSIVITY');
    assert.equal(summary.launchEvaluations['BRD-203'].clearanceState, 'EXPIRING_SOON');
    assert.equal(summary.launchEvaluations['BRD-203'].headroomDays, 3);
    assert.equal(summary.launchEvaluations['BRD-204'].clearanceState, 'BLOCKED_EXCLUSIVITY');

    const plan = computeMinCostSwap(snapshot);
    assert.equal(plan.bestSwapPlan.status, 'OPTIMAL');
    assert.equal(plan.bestSwapPlan.optimalityProven, true);
    assert.equal(plan.bestSwapPlan.swaps.length, 2);
    assert.equal(plan.bestSwapPlan.totalSwapCostUsd, 3_350); // LIK-09 ($2,400) + PHO-14 ($950)
    assert.equal(plan.bestSwapPlan.mediaProtectedUsd, 900_000);
    assert.deepEqual(plan.bestSwapPlan.restoredLaunchIds, ['BRD-202', 'BRD-204']);
  });

  it('holiday-broadcast ($3.2M) exercises nested composite DAG & partial-channel carve-outs preserving cleared Paid Social spend', () => {
    const { snapshot } = createPresetCampaign('holiday-broadcast');
    const summary = evaluateCampaignClearance(snapshot);
    assert.equal(summary.totalMediaBudgetUsd, 3_200_000);
    assert.equal(summary.clearedLaunchCount, 2); // HOL-301, HOL-302
    assert.equal(summary.blockedLaunchCount, 2); // HOL-303, HOL-304
    assert.equal(summary.mediaAtRiskUsd, 1_200_000);

    // Nested deliverable witness path: HOL-303 -> SPOT-HOLIDAY-MASTER -> CUT-HOLIDAY-SOCIAL -> AUD-31
    assert.equal(
      summary.launchEvaluations['HOL-303'].violations[0].witness.formattedPath,
      'HOL-303 → SPOT-HOLIDAY-MASTER → CUT-HOLIDAY-SOCIAL → AUD-31',
    );

    // Partial-slice carve-out on HOL-303 ($150K BROADCAST blocked, $500K PAID_SOCIAL cleared)
    // and HOL-304 ($80K OOH blocked, $470K PAID_SOCIAL cleared)
    const plan = computeMinCostSwap(snapshot);
    assert.equal(plan.bestCarveOutPlan.totalMediaLossUsd, 230_000); // $150K + $80K
    assert.equal(plan.bestCarveOutPlan.preservedMediaUsd, 970_000); // $500K + $470K
    assert.equal(plan.bestSwapPlan.totalSwapCostUsd, 18_500); // AUD-31 -> AUD-35 ($18,500)
    assert.equal(plan.bestSwapPlan.mediaProtectedUsd, 1_200_000);
    assert.equal(plan.recommendedStrategy, 'ASSET_SWAP');
  });

  it('holiday-broadcast: +3d slip on HOL-301 cascades to HOL-302 exposing $2.0M across US/UK broadcast cliff', () => {
    const { snapshot } = createPresetCampaign('holiday-broadcast');
    const sim = simulateDateSlip(snapshot, {
      launchId: 'HOL-301',
      slipDays: 3,
      cascadeDependents: true,
    });
    assert.deepEqual(sim.newlyBlockedLaunchIds, ['HOL-301', 'HOL-302']);
    assert.equal(sim.newlyExposedMediaUsd, 2_000_000);
    assert.equal(sim.tripwireAssets[0].assetId, 'AUD-31');
    assert.equal(sim.tripwireAssets[0].expiryIso, '2026-11-30');
    assert.equal(sim.recommendedSwapPlan?.bestSwapPlan.swaps[0].toAssetId, 'AUD-35');
  });

  it('all 3 presets seed 4 verified SHA-256 genesis audit events (#1-#4) with working Time-Travel Replay frames', () => {
    for (const entry of listPresetCatalog()) {
      const bundle = createPresetCampaign(entry.presetId);
      assert.equal(bundle.genesisEvents.length, 4, `${entry.presetId} must have 4 genesis events`);
      assert.equal(bundle.snapshot.revision, 4);

      const chain = verifyAuditChain(bundle.snapshot.campaignId, bundle.genesisEvents);
      assert.equal(chain.valid, true, `${entry.presetId} genesis chain must verify`);
      assert.equal(chain.checkedEventCount, 4);

      for (let seq = 1; seq <= 4; seq++) {
        const frame = buildReplayFrame(bundle.snapshot.campaignId, bundle.genesisEvents, seq);
        assert.ok(frame, `${entry.presetId} replay frame #${seq} must exist`);
        assert.equal(frame.sequence, seq);
        assert.equal(frame.snapshot.revision, seq);
      }

      // Event #4 snapshot matches head snapshot stamp exactly
      assert.equal(bundle.genesisEvents[3].snapshotAfter?.stamp, bundle.snapshot.stamp);
    }
  });

  it('all launches across all 3 presets emit valid browser-verifiable SHA-256 ClearanceCertificates', () => {
    for (const entry of listPresetCatalog()) {
      const { snapshot } = createPresetCampaign(entry.presetId);
      const summary = evaluateCampaignClearance(snapshot);
      for (const launch of snapshot.launches) {
        const ev = summary.launchEvaluations[launch.id];
        assert.equal(verifyClearanceCertificate(ev.certificate).valid, true);
        assert.equal(verifyClearanceCertificate(ev.certificate, snapshot).valid, true);
      }
    }
  });

  it('supports custom projectKey and campaignId options on createPresetCampaign cleanly', () => {
    const bundle = createPresetCampaign('q1-global-launch', {
      projectKey: 'BRAND',
      campaignId: 'camp-custom-1',
      actorAccountId: 'acct-custom',
      actorDisplayName: 'Alex Mercer',
      isExample: false,
    });
    assert.equal(bundle.snapshot.projectKey, 'BRAND');
    assert.equal(bundle.snapshot.campaignId, 'camp-custom-1');
    assert.equal(bundle.snapshot.isExample, false);
    assert.equal(verifyAuditChain('camp-custom-1', bundle.genesisEvents).valid, true);
  });
});
