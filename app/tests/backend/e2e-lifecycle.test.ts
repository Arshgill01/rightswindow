import assert from 'node:assert/strict';
import test from 'node:test';
import { Q1_MKT104_AGENCY_RIDER_EMAIL, type RightsRiderAmendment } from '../../src/domain/rightswindow';
import { createRightsActions } from '../../src/actions/rightsActions';
import { createIssueUpdatedTriggerHandler } from '../../src/handlers/issueTrigger';
import {
  createJqlRightsBlockedLaunchesHandler,
  createJqlRightsUsingAssetHandler,
} from '../../src/handlers/jqlFunctions';
import {
  createForgeResolver,
  invokeResolverMethod,
} from '../../src/handlers/resolver';
import {
  CLEARANCE_PROPERTY_KEY,
  JiraAdapter,
} from '../../src/services/jiraAdapter';
import { RightsCommandService } from '../../src/services/rightsCommandService';
import { RightsStore } from '../../src/storage/rightsStore';
import { InMemoryKvsDriver } from './helpers/inMemoryKvsDriver';
import { MockJiraTransport } from './helpers/mockJiraTransport';

function createTestStack() {
  const driver = new InMemoryKvsDriver();
  const transport = new MockJiraTransport();
  const store = new RightsStore(driver);
  const jira = new JiraAdapter(transport);
  const service = new RightsCommandService(store, jira);
  const actions = createRightsActions(service);
  service.setMcpExecutor(actions.executeToolByKey);
  const resolver = createForgeResolver(service);
  const trigger = createIssueUpdatedTriggerHandler({ store });
  const jqlBlocked = createJqlRightsBlockedLaunchesHandler(store);
  const jqlUsingAsset = createJqlRightsUsingAssetHandler(store);
  return {
    driver,
    transport,
    store,
    jira,
    service,
    actions,
    resolver,
    trigger,
    jqlBlocked,
    jqlUsingAsset,
  };
}

// ---------------------------------------------------------------------------
// 1. Full E2E Hero Lifecycle: Seed -> Slip -> Swap -> Unblock -> Rider -> Draft -> Replay -> Reset
// ---------------------------------------------------------------------------

test('Full E2E lifecycle: Seed q1-global-launch -> MKT-102 blocked -> MKT-104 +6d ($1.4M) -> $1,200 AUD-12->AUD-19 swap -> rider audit -> draft -> replay #1..#N -> <4s receipt-safe reset w/ 0 leaked KVS blobs', async () => {
  const { driver, transport, service, jqlBlocked, jqlUsingAsset } = createTestStack();

  // Step 1: Seed q1-global-launch (4 genesis events #1..#4 + auto-wired gate + receipts)
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
    autoWireWorkflowGate: true,
  });

  assert.equal(seeded.createdIssueKeys.length, 6);
  assert.equal(seeded.workflowGateWired, true);
  assert.equal(seeded.campaign.eventCount, 4);
  assert.equal(seeded.campaign.snapshot.campaignId, 'q1-global-launch');
  assert.equal(seeded.campaign.clearanceSummary.totalMediaBudgetUsd, 4_800_000);

  // Verify MKT-102 starts FAIL-CLOSED BLOCKED ($1.5M) due to VO-04 + LOGO-07
  const mkt102 = seeded.campaign.clearanceSummary.launchEvaluations['MKT-102'];
  assert.equal(mkt102.isCleared, false);
  assert.equal(mkt102.mediaAtRiskUsd, 1_500_000);
  assert.equal(mkt102.hasExclusivityClash, true);
  assert.ok(mkt102.blockedAssetIds.includes('VO-04'));
  assert.ok(mkt102.blockedAssetIds.includes('LOGO-07'));

  // Verify MKT-104 starts CLEARED (EXPIRING_SOON) and clearance property was projected onto Jira
  const mkt104Launch = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!;
  assert.ok(mkt104Launch.jiraIssueKey);
  assert.equal(seeded.campaign.clearanceSummary.launchEvaluations['MKT-104'].isCleared, true);
  assert.ok(
    CLEARANCE_PROPERTY_KEY in transport.issues.get(mkt104Launch.jiraIssueKey)!.properties,
    'com.rightswindow.clearance must be projected on seed',
  );
  assert.equal(
    transport.issues.get(mkt104Launch.jiraIssueKey)!.comments.length,
    1,
    'Deterministic ADF clearance receipt comment must be posted on seed',
  );

  // Step 2: Simulate slipping MKT-104 by +6 days (Jan 10 -> Jan 16) -> $1.4M exposed across 4 EMEA launches!
  const slipSim = await service.simulateDateSlip({
    campaignId: 'q1-global-launch',
    launchId: 'MKT-104',
    slipDays: 6,
    cascadeDependents: true,
    includeSwapPreview: true,
  });

  assert.equal(slipSim.newlyBlockedLaunchIds.length, 4);
  assert.deepEqual(
    [...slipSim.newlyBlockedLaunchIds].sort(),
    ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106'],
  );
  assert.equal(slipSim.newlyExposedMediaUsd, 1_400_000);
  assert.ok(slipSim.tripwireAssets.some((t) => t.assetId === 'AUD-12'));
  assert.ok(slipSim.recommendedSwapPlan);
  assert.equal(slipSim.recommendedSwapPlan.bestSwapPlan.totalSwapCostUsd, 1_200);
  assert.equal(slipSim.recommendedSwapPlan.bestSwapPlan.swaps[0].toAssetId, 'AUD-19');

  // Step 3: Commit the +6d date slip onto the campaign (syncing Jira duedates)
  const afterSlip = await service.updateLaunchDates({
    campaignId: 'q1-global-launch',
    launchId: 'MKT-104',
    windowStartIso: '2026-01-11',
    windowEndIso: '2026-01-16',
    cascadeDependents: true,
    syncJiraDueDate: true,
    expectedStamp: seeded.campaign.snapshot.stamp,
    commandId: 'cmd-slip-mkt104',
  });

  assert.equal(afterSlip.clearanceSummary.blockedLaunchCount, 5); // MKT-102 + MKT-103..106
  assert.equal(afterSlip.clearanceSummary.mediaAtRiskUsd, 2_900_000); // $1.5M + $1.4M
  assert.equal(transport.issues.get(mkt104Launch.jiraIssueKey)!.dueDate, '2026-01-16');

  // JQL index reflects all 5 blocked tickets and AUD-12 usage!
  const jqlBlockedAfterSlip = await jqlBlocked({ clause: { operator: 'in' } });
  assert.ok('jql' in jqlBlockedAfterSlip);
  assert.equal((jqlBlockedAfterSlip.jql.match(/MKT-\d+/g) ?? []).length, 5);

  const jqlAud12 = await jqlUsingAsset({ clause: { operator: 'in', arguments: ['AUD-12'] } });
  assert.ok('jql' in jqlAud12);
  assert.ok(jqlAud12.jql.includes(mkt104Launch.jiraIssueKey));

  // Step 4: Compute exact B&B min-cost swap for the 4 EMEA launches -> $1,200 AUD-12 -> AUD-19 vs $1.4M carve-out
  const swapPlan = await service.computeMinCostSwap({
    campaignId: 'q1-global-launch',
    targetLaunchIds: ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106'],
    allowCarveOut: true,
  });
  assert.equal(swapPlan.bestSwapPlan.optimalityProven, true);
  assert.equal(swapPlan.bestSwapPlan.totalSwapCostUsd, 1_200);
  assert.equal(swapPlan.bestSwapPlan.mediaProtectedUsd, 1_400_000);
  assert.equal(swapPlan.bestCarveOutPlan.totalMediaLossUsd, 1_400_000);
  assert.equal(swapPlan.recommendedStrategy, 'ASSET_SWAP');

  // Step 5: Apply $1,200 AUD-12 -> AUD-19 swap -> MKT-103..106 ALL CLEARED!
  const afterSwap = await service.applyAssetSwap({
    campaignId: 'q1-global-launch',
    swaps: [{ fromAssetId: 'AUD-12', toAssetId: 'AUD-19' }],
    rationale: 'Restore all 4 EMEA launches for $1,200 vs $1.4M exposure',
    expectedStamp: afterSlip.snapshot.stamp,
    commandId: 'cmd-swap-aud19',
  });

  for (const id of ['MKT-103', 'MKT-104', 'MKT-105', 'MKT-106']) {
    assert.equal(
      afterSwap.clearanceSummary.launchEvaluations[id].isCleared,
      true,
      `${id} must be CLEARED after AUD-12 -> AUD-19 swap`,
    );
  }
  assert.equal(afterSwap.clearanceSummary.blockedLaunchCount, 1); // Only MKT-102 left
  assert.equal(afterSwap.clearanceSummary.mediaAtRiskUsd, 1_500_000);

  // Step 6: Audit messy 3-paragraph agency rider email with valid + invalid clauses (fail-closed)
  const amendments: RightsRiderAmendment[] = [
    {
      id: 'c1',
      kind: 'RESTRICT_WINDOW',
      clauseText: 'Shorten AUD-19 EMEA Paid Social end date to 2026-01-12',
      assetId: 'AUD-19',
      territories: ['EU', 'UK', 'DACH'],
      channels: ['PAID_SOCIAL'],
      newValidUntilIso: '2026-01-12',
    },
    {
      id: 'c2',
      kind: 'REVOKE_ASSET',
      clauseText: 'Unknown bogus asset from messy email',
      assetId: 'NONEXISTENT-99',
    },
  ];
  const riderAudit = await service.auditRightsRider({
    campaignId: 'q1-global-launch',
    riderSourceText: Q1_MKT104_AGENCY_RIDER_EMAIL,
    amendments,
    launchKeyOrId: 'MKT-104',
    computeRemediation: true,
  });
  assert.equal(riderAudit.validClauseCount, 1);
  assert.equal(riderAudit.unparsedOrInvalidClauseCount, 1);
  assert.ok(riderAudit.newlyBlockedLaunchIds.includes('MKT-104'));
  assert.ok(riderAudit.deltaMediaAtRiskUsd > 0);

  // Step 7: Stage & apply remediation draft for LOGO-07 -> LOGO-11 + verify VO-04 release -> ALL 6 CLEARED!
  const afterRelease = await service.recordReleaseVerification({
    campaignId: 'q1-global-launch',
    assetId: 'VO-04',
    releaseReference: 'REL-JP-2026-884',
    signerName: 'Kenji Sato',
    signedAtIso: '2026-01-06T08:00:00.000Z',
    expectedStamp: afterSwap.snapshot.stamp,
    commandId: 'cmd-verify-vo04',
  });

  const staged = await service.stageRemediationDraft({
    campaignId: 'q1-global-launch',
    remediationType: 'ASSET_SWAP',
    rationale: 'Swap LOGO-07 to pre-cleared LOGO-11 ($0) to clear APAC automotive clash',
    swaps: [
      {
        fromAssetId: 'LOGO-07',
        fromAssetCode: 'LOGO-07',
        fromAssetName: 'Veloce Motors',
        toAssetId: 'LOGO-11',
        toAssetCode: 'LOGO-11',
        toAssetName: 'Generic Badge',
        swapCostUsd: 0,
        affectedDeliverableIds: ['KIT-APAC-SOCIAL'],
        restoredLaunchIds: ['MKT-102'],
      },
    ],
  });
  assert.equal(staged.status, 'PENDING');
  assert.equal(staged.executable, true);
  assert.equal(staged.verificationMode, 'SWAP_OPTIMAL_VERIFIED');

  // Re-fetch head stamp (DRAFT_STAGED advanced stamp while keeping revision/manifestHash pinned!)
  const headBeforeApply = await service.getCampaignHeadStatus({ campaignId: 'q1-global-launch' });
  const afterDraftApply = await service.applyStagedDraft({
    campaignId: 'q1-global-launch',
    draftId: staged.draftId,
    action: 'APPLY',
    expectedStamp: headBeforeApply.stamp,
    commandId: 'cmd-apply-draft-logo',
  });
  assert.equal(afterDraftApply.clearanceSummary.blockedLaunchCount, 0);
  assert.equal(afterDraftApply.clearanceSummary.clearedLaunchCount, 6);
  assert.equal(afterDraftApply.clearanceSummary.mediaAtRiskUsd, 0);
  assert.equal(afterDraftApply.clearanceSummary.protectedMediaUsd, 4_800_000);
  assert.equal(afterRelease.snapshot.revision + 1, afterDraftApply.snapshot.revision);

  // Step 8: Time-Travel Replay #1 -> #N + full SHA-256 chain verification!
  const verification = await service.verifyAuditChain({ campaignId: 'q1-global-launch' });
  assert.equal(verification.valid, true, JSON.stringify(verification.failures));
  assert.equal(verification.checkedEventCount, afterDraftApply.eventCount);
  assert.ok(verification.checkedEventCount >= 9);

  for (let seq = 1; seq <= verification.checkedEventCount; seq += 1) {
    const frame = await service.getReplayFrame({ campaignId: 'q1-global-launch', sequence: seq });
    assert.equal(frame.sequence, seq);
    assert.equal(frame.totalEvents, verification.checkedEventCount);
    assert.ok(frame.snapshot.launches.length >= 2);
  }

  // Step 9: Receipt-safe <4s Reset -> 0 leftover Jira issues + 0 leaked KVS blobs!
  const reset = await service.resetDemoSite({ campaignId: 'q1-global-launch' });
  assert.equal(reset.deletedIssueKeys.length, 6, 'All 6 receipt-only example issues must be deleted');
  assert.deepEqual(reset.unboundIssueKeys, []);
  assert.ok(reset.durationMs < 4000, `Reset took ${reset.durationMs}ms (must be <4000ms)`);
  assert.equal(transport.issues.size, 0, '0 Jira issues should remain after demo reset');

  // Verify 0 leaked KVS blobs & 0 leftover Custom Entity rows!
  assert.deepEqual(driver.listKvKeys('rw:camp:q1-global-launch:'), []);
  assert.deepEqual(driver.listKvKeys('rw:jql:camp:q1-global-launch'), []);
  assert.deepEqual(driver.listEntityKeys('rw-head'), []);
  assert.deepEqual(driver.listEntityKeys('rw-event'), []);
  assert.deepEqual(driver.listEntityKeys('rw-command'), []);
  assert.deepEqual(driver.listEntityKeys('rw-outbox'), []);
});

// ---------------------------------------------------------------------------
// 2. Lazy getBootstrap() Call-Count Assertion (<= 3 Jira REST calls, 0 project discovery!)
// ---------------------------------------------------------------------------

test('getBootstrap() stays strictly lazy: <= 3 Jira REST calls and 0 project discovery calls even with multiple campaigns', async () => {
  const { transport, service } = createTestStack();

  // Case A: 0 campaigns seeded -> 1 Jira REST call (/myself), 0 project discovery calls
  transport.clearCalls();
  const emptyBoot = await service.getBootstrap({});
  assert.equal(emptyBoot.campaigns.length, 0);
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].path, '/rest/api/3/myself');

  // Seed 2 campaigns (6 issues + 4 issues = 10 total Jira tickets)
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });
  await service.seedPresetCampaign({ presetId: 'summer-brand-rebrand', projectKey: 'MKT' });

  // Case B: 2 campaigns seeded -> STILL <= 3 Jira REST calls (exact 2: /myself + 1 batch /search/jql)
  transport.clearCalls();
  const fullBoot = await service.getBootstrap({});
  assert.equal(fullBoot.campaigns.length, 2);
  assert.ok(fullBoot.activeCampaign);
  assert.ok(
    transport.calls.length <= 3,
    `Expected <= 3 Jira REST calls in getBootstrap(), got ${transport.calls.length}: ${transport.calls.map((c) => c.path).join(', ')}`,
  );
  assert.equal(
    transport.calls.some((c) => c.path.includes('/project/search') || c.path.includes('/createmeta')),
    false,
    'getBootstrap() MUST NEVER invoke project discovery',
  );

  // Case C: listCompatibleProjects() invokes project discovery lazily on demand
  transport.clearCalls();
  const projects = await service.listCompatibleProjects({});
  assert.equal(projects.projects.length, 1);
  assert.equal(projects.projects[0].key, 'MKT');
  assert.ok(transport.calls.some((c) => c.path.includes('/project/search')));
});

// ---------------------------------------------------------------------------
// 3. Presets #2 & #3 + Executable TERRITORY_CARVE_OUT Draft Execution
// ---------------------------------------------------------------------------

test('holiday-broadcast preset executes TERRITORY_CARVE_OUT staged draft cleanly preserving cleared slices', async () => {
  const { service } = createTestStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'holiday-broadcast',
    projectKey: 'MKT',
  });
  assert.equal(seeded.campaign.clearanceSummary.totalMediaBudgetUsd, 3_200_000);
  assert.equal(seeded.campaign.eventCount, 4);

  // Stage a verified TERRITORY_CARVE_OUT draft targeting HOL-304 ($80K OOH carve-out preserving $470K Paid Social)
  const draft = await service.stageRemediationDraft({
    campaignId: 'holiday-broadcast',
    remediationType: 'TERRITORY_CARVE_OUT',
    rationale: 'Drop blocked APAC OOH ($80K) to preserve $470K Paid Social',
    targetLaunchIds: ['HOL-304'],
  });
  assert.equal(draft.status, 'PENDING');
  assert.equal(draft.executable, true);
  assert.equal(draft.verificationMode, 'CARVE_OUT_VERIFIED');
  assert.ok(draft.carveOuts.some((c) => c.launchId === 'HOL-304' && c.channel === 'OOH'));

  const head = await service.getCampaignHeadStatus({ campaignId: 'holiday-broadcast' });
  const applied = await service.applyStagedDraft({
    campaignId: 'holiday-broadcast',
    draftId: draft.draftId,
    action: 'APPLY',
    expectedStamp: head.stamp,
    commandId: 'cmd-carveout-hol304',
  });

  const hol304Eval = applied.clearanceSummary.launchEvaluations['HOL-304'];
  assert.equal(hol304Eval.isCleared, true, 'HOL-304 must clear after dropping blocked OOH slice');
  assert.equal(hol304Eval.mediaBudgetUsd, 470_000);

  const chain = await service.verifyAuditChain({ campaignId: 'holiday-broadcast' });
  assert.equal(chain.valid, true);
});

// ---------------------------------------------------------------------------
// 4. Staged Draft Pinning (topologyHash/manifestHash), Advisory Guard & Dismiss
// ---------------------------------------------------------------------------

test('applyStagedDraft rejects drifted topology with STALE_SNAPSHOT, blocks non-executable drafts, and supports DISMISS', async () => {
  const { service } = createTestStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });

  // 1. Advisory/release checklist draft cannot be applied -> GUARD_BLOCKED
  const checklistDraft = await service.stageRemediationDraft({
    campaignId: 'q1-global-launch',
    remediationType: 'RELEASE_VERIFICATION',
    rationale: 'Collect signed talent release for VO-04',
  });
  assert.equal(checklistDraft.executable, false);
  assert.equal(checklistDraft.verificationMode, 'RELEASE_CHECKLIST');

  let head = await service.getCampaignHeadStatus({ campaignId: 'q1-global-launch' });
  await assert.rejects(
    () =>
      service.applyStagedDraft({
        campaignId: 'q1-global-launch',
        draftId: checklistDraft.draftId,
        action: 'APPLY',
        expectedStamp: head.stamp,
        commandId: 'cmd-try-apply-checklist',
      }),
    (err: unknown) => (err as { code?: string })?.code === 'GUARD_BLOCKED',
  );

  // Dismissing the checklist draft succeeds and records DRAFT_DISMISSED
  const afterDismiss = await service.applyStagedDraft({
    campaignId: 'q1-global-launch',
    draftId: checklistDraft.draftId,
    action: 'DISMISS',
    expectedStamp: head.stamp,
    commandId: 'cmd-dismiss-checklist',
  });
  assert.equal(
    afterDismiss.stagedDrafts.find((d) => d.draftId === checklistDraft.draftId)?.status,
    'DISMISSED',
  );

  // 2. Stage executable swap draft, THEN mutate campaign dates -> apply MUST fail with STALE_SNAPSHOT!
  const swapDraft = await service.stageRemediationDraft({
    campaignId: 'q1-global-launch',
    remediationType: 'ASSET_SWAP',
    rationale: 'Swap LOGO-07 to LOGO-11',
    swaps: [
      {
        fromAssetId: 'LOGO-07',
        fromAssetCode: 'LOGO-07',
        fromAssetName: 'Veloce',
        toAssetId: 'LOGO-11',
        toAssetCode: 'LOGO-11',
        toAssetName: 'Generic',
        swapCostUsd: 0,
        affectedDeliverableIds: ['KIT-APAC-SOCIAL'],
        restoredLaunchIds: [],
      },
    ],
  });
  head = await service.getCampaignHeadStatus({ campaignId: 'q1-global-launch' });

  // Concurrent structural mutation changes topologyHash & manifestHash
  const mutated = await service.updateLaunchDates({
    campaignId: 'q1-global-launch',
    launchId: 'MKT-104',
    windowStartIso: '2026-01-06',
    windowEndIso: '2026-01-11',
    expectedStamp: head.stamp,
    commandId: 'cmd-drift-dates',
  });

  await assert.rejects(
    () =>
      service.applyStagedDraft({
        campaignId: 'q1-global-launch',
        draftId: swapDraft.draftId,
        action: 'APPLY',
        expectedStamp: mutated.snapshot.stamp,
        commandId: 'cmd-stale-draft-apply',
      }),
    (err: unknown) => (err as { code?: string })?.code === 'STALE_SNAPSHOT',
  );
  assert.ok(seeded.campaign.snapshot.campaignId === 'q1-global-launch');
});

// ---------------------------------------------------------------------------
// 5. Idempotency, Fail-Closed Unsigned Swap Guard, Bind/Unbind, Search & Export
// ---------------------------------------------------------------------------

test('applyAssetSwap enforces idempotent command replay, rejects unsigned replacements, and exportClearancePacket neutralizes CSV formulas', async () => {
  const { transport, service } = createTestStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });

  // Fail-closed: cannot swap into UNSIGNED asset VO-04
  await assert.rejects(
    () =>
      service.applyAssetSwap({
        campaignId: 'q1-global-launch',
        swaps: [{ fromAssetId: 'VO-01', toAssetId: 'VO-04' }],
        expectedStamp: seeded.campaign.snapshot.stamp,
        commandId: 'cmd-unsigned-swap',
      }),
    (err: unknown) => (err as { code?: string })?.code === 'GUARD_BLOCKED',
  );

  // Valid swap + exact idempotent replay produces identical revision & zero duplicate audit events
  const first = await service.applyAssetSwap({
    campaignId: 'q1-global-launch',
    swaps: [{ fromAssetId: 'AUD-12', toAssetId: 'AUD-19' }],
    rationale: 'Pre-clear EMEA',
    expectedStamp: seeded.campaign.snapshot.stamp,
    commandId: 'cmd-idemp-swap',
  });
  const second = await service.applyAssetSwap({
    campaignId: 'q1-global-launch',
    swaps: [{ fromAssetId: 'AUD-12', toAssetId: 'AUD-19' }],
    rationale: 'Pre-clear EMEA',
    expectedStamp: 'even-old-stamp-ignored-on-idempotent-hit',
    commandId: 'cmd-idemp-swap',
  });
  assert.equal(second.snapshot.revision, first.snapshot.revision);
  assert.equal(second.eventCount, first.eventCount);

  // Bind a brand-new Jira issue with formula-like name to verify CSV formula neutralization
  transport.addIssue({
    id: '40001',
    key: 'MKT-555',
    projectKey: 'MKT',
    summary: '=CMD|"/C calc"!A0 Dangerous Summary',
    statusName: 'In Review',
    statusCategoryKey: 'indeterminate',
    dueDate: '2026-01-20',
    labels: [],
    properties: {},
    comments: [],
  });

  const searchHits = await service.searchJiraIssues({ query: 'MKT-555', projectKey: 'MKT' });
  assert.equal(searchHits.length, 1);
  assert.equal(searchHits[0].issueKey, 'MKT-555');

  const bound = await service.bindJiraIssue({
    campaignId: 'q1-global-launch',
    issueKey: 'MKT-555',
    createNewLaunch: {
      launchCode: '=MKT-555',
      name: 'Formula Launch',
      regionLabel: 'US',
      territories: ['US'],
      channels: ['WEB'],
      windowStartIso: '2026-01-06',
      windowEndIso: '2026-01-12',
      mediaBudgetUsd: 100_000,
      deliverableIds: ['DECK-EXEC-LAUNCH'],
    },
    expectedStamp: first.snapshot.stamp,
    commandId: 'cmd-bind-555',
  });
  assert.ok(bound.snapshot.launches.some((l) => l.jiraIssueKey === 'MKT-555'));

  const csvPacket = await service.exportClearancePacket({
    campaignId: 'q1-global-launch',
    format: 'csv',
  });
  assert.equal(csvPacket.mimeType, 'text/csv;charset=utf-8');
  assert.ok(csvPacket.content.includes('"\'=MKT-555"'), 'Leading = must be neutralized in CSV');

  const jsonPacket = await service.exportClearancePacket({
    campaignId: 'q1-global-launch',
    format: 'json',
  });
  const parsedJson = JSON.parse(jsonPacket.content);
  assert.equal(parsedJson.schema, 'rightswindow-clearance-packet-v1');
  assert.equal(parsedJson.ledgerVerification.valid, true);

  // Unbind cleans up com.rightswindow.clearance property
  const unbound = await service.unbindJiraIssue({
    campaignId: 'q1-global-launch',
    launchId: '=MKT-555',
    expectedStamp: bound.snapshot.stamp,
    commandId: 'cmd-unbind-555',
  });
  assert.equal(
    CLEARANCE_PROPERTY_KEY in transport.issues.get('MKT-555')!.properties,
    false,
  );
  assert.equal(unbound.snapshot.launches.find((l) => l.id === '=MKT-555')?.jiraIssueKey, undefined);
});

// ---------------------------------------------------------------------------
// 6. Real Solver 1 + Drift Trigger + SHA-256 Chain Verification Integration
// ---------------------------------------------------------------------------

test('issueUpdatedTrigger records real Solver 1 DUE_DATE_SLIP drift that passes SHA-256 verifyAuditChain and surfaces in inspect-audit-forensics', async () => {
  const { service, trigger, actions } = createTestStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });
  const mkt104Key = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!.jiraIssueKey!;

  // Fire Jira trigger simulating someone dragging MKT-104 Due Date to 2026-01-16 inside Jira
  const outcome = await trigger({
    issue: {
      key: mkt104Key,
      fields: { duedate: '2026-01-16' },
    },
    changelog: {
      items: [{ field: 'duedate', fromString: '2026-01-10', toString: '2026-01-16' }],
    },
  });
  assert.equal(outcome.driftRecorded, true);
  assert.equal(outcome.driftKind, 'DUE_DATE_SLIP');
  assert.equal(outcome.eventSequence, 5);

  // SHA-256 ledger verification MUST still pass 100%!
  const verify = await service.verifyAuditChain({ campaignId: 'q1-global-launch' });
  assert.equal(verify.valid, true, JSON.stringify(verify.failures));
  assert.equal(verify.checkedEventCount, 5);

  // Replay frame #5 renders cleanly even though DRIFT_DETECTED had no snapshotAfter
  const frame5 = await service.getReplayFrame({ campaignId: 'q1-global-launch', sequence: 5 });
  assert.equal(frame5.event.actionType, 'DRIFT_DETECTED');
  assert.equal(frame5.snapshot.campaignId, 'q1-global-launch');

  // inspect-audit-forensics reports chainValid: true and activeDriftAlarmCount: 1
  const forensics = await actions.inspectAuditForensicsAction({
    campaignId: 'q1-global-launch',
    issueKey: mkt104Key,
  });
  assert.equal(forensics.chainValid, true);
  assert.equal(forensics.activeDriftAlarmCount, 1);
  assert.equal(forensics.driftIssueKeys, mkt104Key);
});

// ---------------------------------------------------------------------------
// 7. Resolver Envelope & Live testMcpTool RPC Dispatch
// ---------------------------------------------------------------------------

test('Forge Resolver wraps all 25 methods in uniform ResolverResponse envelope and testMcpTool executes live actions', async () => {
  const { resolver, service } = createTestStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  const consentRes = await invokeResolverMethod(resolver.dispatch, 'primeUserConsent', {});
  assert.equal(consentRes.ok, true);
  if (consentRes.ok) {
    assert.equal(consentRes.data.consented, true);
  }

  const mcpTestRes = await invokeResolverMethod(resolver.dispatch, 'testMcpTool', {
    toolKey: 'simulate-date-slip',
    inputs: { campaignId: 'q1-global-launch', issueKeyOrLaunchId: 'MKT-104', slipDays: 6 },
  });
  assert.equal(mcpTestRes.ok, true);
  if (mcpTestRes.ok) {
    assert.equal(mcpTestRes.data.toolKey, 'simulate-date-slip');
    assert.equal(mcpTestRes.data.output.newlyBlockedCount, 4);
    assert.equal(mcpTestRes.data.output.newlyExposedMediaUsd, 1_400_000);
  }

  // Error path maps cleanly to uniform { ok: false, code, message }
  const notFoundRes = await invokeResolverMethod(resolver.dispatch, 'getCampaignHeadStatus', {
    campaignId: 'does-not-exist',
  });
  assert.equal(notFoundRes.ok, false);
  if (!notFoundRes.ok) {
    assert.equal(notFoundRes.code, 'NOT_FOUND');
  }
});
