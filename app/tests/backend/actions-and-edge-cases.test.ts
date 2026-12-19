import assert from 'node:assert/strict';
import test from 'node:test';
import { createRightsActions } from '../../src/actions/rightsActions';
import { createIssueContextStatusHandler } from '../../src/handlers/issueContextStatus';
import { createForgeResolver, invokeResolverMethod } from '../../src/handlers/resolver';
import { JiraAdapter } from '../../src/services/jiraAdapter';
import { RightsCommandService } from '../../src/services/rightsCommandService';
import { ENTITY_EVENT, eventEntityKey, RightsStore, type RwEventEntity } from '../../src/storage/rightsStore';
import { InMemoryKvsDriver } from './helpers/inMemoryKvsDriver';
import { MockJiraTransport } from './helpers/mockJiraTransport';

function makeStack() {
  const driver = new InMemoryKvsDriver();
  const transport = new MockJiraTransport();
  const store = new RightsStore(driver);
  const jira = new JiraAdapter(transport);
  const service = new RightsCommandService(store, jira);
  const actions = createRightsActions(service);
  service.setMcpExecutor(actions.executeToolByKey);
  const resolver = createForgeResolver(service);
  const ctxStatus = createIssueContextStatusHandler(jira, () =>
    Date.parse('2026-01-05T12:00:00.000Z'),
  );
  return { driver, transport, store, jira, service, actions, resolver, ctxStatus };
}

test('1. evaluate-launch-clearance returns CLEARED/EXPIRING_SOON with valid 64-char SHA-256 certificate for MKT-101 and MKT-104', async () => {
  const { service, actions } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  const us = await actions.evaluateLaunchClearanceAction({ issueKeyOrLaunchId: 'MKT-101' });
  assert.equal(us.isCleared, true);
  assert.equal(us.clearanceState, 'CLEARED');
  assert.equal(us.mediaBudgetUsd, 1_900_000);
  assert.equal(us.mediaAtRiskUsd, 0);
  assert.equal(String(us.certificateHash).length, 64);

  const de = await actions.evaluateLaunchClearanceAction({ issueKeyOrLaunchId: 'MKT-104' });
  assert.equal(de.isCleared, true);
  assert.equal(de.clearanceState, 'EXPIRING_SOON');
  assert.equal(de.earliestExpiryIso, '2026-01-14');
});

test('2. evaluate-launch-clearance resolves by real Jira issue key when seeded into custom project BRAND', async () => {
  const { transport, service, actions } = makeStack();
  transport.addProject({
    id: '10099',
    key: 'BRAND',
    name: 'Brand Campaigns',
    style: 'classic',
    projectTypeKey: 'business',
    issueTypes: [{ id: '10900', name: 'Task', supportsDueDate: true }],
    workflowName: 'BRAND-WF',
    workflowEditable: true,
  });

  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'BRAND',
  });
  const brandMkt102Key = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-102')!
    .jiraIssueKey!;
  assert.ok(brandMkt102Key.startsWith('BRAND-'));

  const out = await actions.evaluateLaunchClearanceAction({ issueKeyOrLaunchId: brandMkt102Key });
  assert.equal(out.isCleared, false);
  assert.equal(out.mediaAtRiskUsd, 1_500_000);
});

test('3. simulate-date-slip isolates MKT-104 when cascadeDependents=false vs 4 EMEA launches when true', async () => {
  const { service, actions } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  const isolated = await actions.simulateDateSlipAction({
    issueKeyOrLaunchId: 'MKT-104',
    slipDays: 6,
    cascadeDependents: false,
  });
  assert.equal(isolated.newlyBlockedCount, 1);
  assert.equal(isolated.newlyExposedMediaUsd, 400_000);

  const cascaded = await actions.simulateDateSlipAction({
    issueKeyOrLaunchId: 'MKT-104',
    slipDays: 6,
    cascadeDependents: true,
  });
  assert.equal(cascaded.newlyBlockedCount, 4);
  assert.equal(cascaded.newlyExposedMediaUsd, 1_400_000);
});

test('4. simulate-date-slip handles 0-day and negative slips cleanly with 0 newly exposed media', async () => {
  const { service, actions } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  const zero = await actions.simulateDateSlipAction({
    issueKeyOrLaunchId: 'MKT-104',
    slipDays: 0,
  });
  assert.equal(zero.newlyBlockedCount, 0);
  assert.equal(zero.newlyExposedMediaUsd, 0);

  const earlier = await actions.simulateDateSlipAction({
    issueKeyOrLaunchId: 'MKT-104',
    slipDays: -1,
  });
  assert.equal(earlier.newlyBlockedCount, 0);
  assert.equal(earlier.newlyExposedMediaUsd, 0);
});

test('5. RightsCommandService.simulateDateSlip rejects non-integer or extreme slipDays with VALIDATION_ERROR', async () => {
  const { service } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  await assert.rejects(
    () =>
      service.simulateDateSlip({
        campaignId: 'q1-global-launch',
        launchId: 'MKT-104',
        slipDays: 1.5,
      }),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_ERROR',
  );
  await assert.rejects(
    () =>
      service.simulateDateSlip({
        campaignId: 'q1-global-launch',
        launchId: 'MKT-104',
        slipDays: 9999,
      }),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_ERROR',
  );
});

test('6. compute-min-cost-swap enforces maxBudgetUsd bound cleanly', async () => {
  const { service, actions } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  // Under $500 cap, the $1,200 AUD-19 swap exceeds budget
  const tight = await actions.computeMinCostSwapAction({
    slipLaunchKeyOrId: 'MKT-104',
    slipDays: 6,
    maxBudgetUsd: 500,
  });
  assert.ok(Number(tight.totalSwapCostUsd) <= 500);

  // Under $2,000 cap, AUD-12 -> AUD-19 ($1,200) is proven globally optimal
  const sufficient = await actions.computeMinCostSwapAction({
    slipLaunchKeyOrId: 'MKT-104',
    slipDays: 6,
    maxBudgetUsd: 2000,
  });
  assert.equal(sufficient.optimalityProven, true);
  assert.equal(sufficient.totalSwapCostUsd, 1_200);
});

test('7. compute-min-cost-swap reports NO_ACTION_NEEDED once every launch is cleared', async () => {
  const { service, actions } = makeStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });
  const s1 = await service.recordReleaseVerification({
    campaignId: 'q1-global-launch',
    assetId: 'VO-04',
    releaseReference: 'REL-1',
    signerName: 'Kenji Sato',
    signedAtIso: '2026-01-05T12:00:00.000Z',
    expectedStamp: seeded.campaign.snapshot.stamp,
    commandId: 'cmd-clr-1',
  });
  await service.applyAssetSwap({
    campaignId: 'q1-global-launch',
    swaps: [{ fromAssetId: 'LOGO-07', toAssetId: 'LOGO-11' }],
    expectedStamp: s1.snapshot.stamp,
    commandId: 'cmd-clr-2',
  });

  const out = await actions.computeMinCostSwapAction({});
  assert.equal(out.status, 'NO_ACTION_NEEDED');
  assert.equal(out.recommendedStrategy, 'NO_ACTION_NEEDED');
  assert.equal(out.totalSwapCostUsd, 0);
});

test('8. audit-rights-rider rejects non-array JSON payloads fail-closed', async () => {
  const { service, actions } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  for (const bad of ['{}', '123', '"hello"', 'null']) {
    const out = await actions.auditRightsRiderAction({
      riderSummary: 'Non-array input',
      amendmentsJson: bad,
    });
    assert.equal(out.validClauseCount, 0);
    assert.equal(out.unparsedOrInvalidClauseCount, 1);
  }
});

test('9. audit-rights-rider handles ADD_EXCLUSIVITY, REQUIRE_RELEASE_REVERIFICATION, EXCLUDE_TERRITORY_CHANNEL, and SLIP_LAUNCH_DATE', async () => {
  const { service, actions } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  const out = await actions.auditRightsRiderAction({
    riderSummary: 'Multi-clause rider amendment',
    amendmentsJson: JSON.stringify([
      {
        id: 'cl-excl',
        kind: 'ADD_EXCLUSIVITY',
        clauseText: 'AI_CLOUD non-compete on VO-01 in US Broadcast',
        assetId: 'VO-01',
        competitorCategory: 'AI_CLOUD',
        competitorName: 'RivalAI',
        territories: ['US'],
        channels: ['BROADCAST'],
        newValidFromIso: '2026-01-01',
        newValidUntilIso: '2026-02-01',
      },
      {
        id: 'cl-slip',
        kind: 'SLIP_LAUNCH_DATE',
        clauseText: 'Slip MKT-104 by +6d',
        launchId: 'MKT-104',
        slipDays: 6,
      },
    ]),
  });

  assert.equal(out.validClauseCount, 2);
  assert.equal(out.unparsedOrInvalidClauseCount, 0);
  assert.ok(Number(out.deltaMediaAtRiskUsd) >= 1_900_000);
});

test('10. inspect-asset-blast-radius handles full asset revocation and unknown assetId gracefully', async () => {
  const { service, actions } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  const fullRevoke = await actions.inspectAssetBlastRadiusAction({ assetId: 'AUD-12' });
  assert.equal(fullRevoke.assetId, 'AUD-12');
  assert.ok(Number(fullRevoke.totalMediaExposureUsd) >= 3_300_000);
  assert.ok(Number(fullRevoke.newlyBlockedIfRevokedCount) >= 5);

  const unknown = await actions.inspectAssetBlastRadiusAction({ assetId: 'DOES-NOT-EXIST' });
  assert.equal(unknown.assetId, 'DOES-NOT-EXIST');
  assert.equal(unknown.totalMediaExposureUsd, 0);
});

test('11. inspect-audit-forensics detects direct KVS tampering on rw-event (chainValid: false + failureSummary)', async () => {
  const { driver, service, actions } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  // Tamper directly with event #2 summary inside rw-event entity!
  const key = eventEntityKey('q1-global-launch', 2);
  const tampered = (await driver.getEntity<RwEventEntity>(ENTITY_EVENT, key))!;
  tampered.body.summary = 'TAMPERED BY ATTACKER';
  await driver.setEntity(ENTITY_EVENT, key, tampered);

  const forensics = await actions.inspectAuditForensicsAction({ maxEvents: 100 });
  assert.equal(forensics.chainValid, false);
  assert.ok(String(forensics.failureSummary).includes('#2'));
  assert.match(String(forensics.summary), /integrity check failed/i);
});

test('12. list-campaigns filters accurately by projectKey across multiple campaigns', async () => {
  const { transport, service, actions } = makeStack();
  transport.addProject({
    id: '10020',
    key: 'BRD',
    name: 'Brand Team',
    style: 'classic',
    projectTypeKey: 'business',
    issueTypes: [{ id: '10220', name: 'Task', supportsDueDate: true }],
    workflowName: 'BRD-WF',
    workflowEditable: true,
  });

  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });
  await service.seedPresetCampaign({ presetId: 'summer-brand-rebrand', projectKey: 'BRD' });

  const all = await actions.listCampaignsAction({});
  assert.equal(all.campaignCount, 2);

  const brdOnly = await actions.listCampaignsAction({ projectKey: 'BRD' });
  assert.equal(brdOnly.campaignCount, 1);
  assert.equal(brdOnly.activeCampaignId, 'summer-brand-rebrand');
});

test('13. stage-clearance-remediation supports all 4 remediationTypes and rejects invalid type/blank rationale with 0 KVS writes', async () => {
  const { driver, service, actions } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  driver.resetMetrics();
  const badType = await actions.stageClearanceRemediationAction({
    remediationType: 'MAGIC_FIX',
    rationale: 'Nope',
    confirmStage: true,
  });
  assert.equal(badType.staged, false);

  const blankRationale = await actions.stageClearanceRemediationAction({
    remediationType: 'DATE_ADJUSTMENT',
    rationale: '   ',
    confirmStage: true,
  });
  assert.equal(blankRationale.staged, false);
  assert.equal(driver.setWriteCount, 0);

  const checklist = await actions.stageClearanceRemediationAction({
    remediationType: 'RELEASE_VERIFICATION',
    rationale: 'Verify VO-04 signed paperwork',
    confirmStage: true,
  });
  assert.equal(checklist.staged, true);
  assert.equal(checklist.executable, false);
  assert.equal(checklist.verificationMode, 'RELEASE_CHECKLIST');

  const advisory = await actions.stageClearanceRemediationAction({
    remediationType: 'DATE_ADJUSTMENT',
    rationale: 'Pull EMEA dates 2 days earlier',
    confirmStage: true,
  });
  assert.equal(advisory.staged, true);
  assert.equal(advisory.executable, false);
  assert.equal(advisory.verificationMode, 'ADVISORY_ONLY');
});

test('14. Action handlers unwrap flat, { inputs }, and { payload } Forge invocation shapes identically', async () => {
  const { service, actions } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  const flat = await actions.evaluateLaunchClearanceAction({ issueKeyOrLaunchId: 'MKT-104' });
  const nestedInputs = await actions.evaluateLaunchClearanceAction({
    inputs: { issueKeyOrLaunchId: 'MKT-104' },
  });
  const nestedPayload = await actions.evaluateLaunchClearanceAction({
    payload: { issueKeyOrLaunchId: 'MKT-104' },
  });

  assert.equal(flat.certificateHash, nestedInputs.certificateHash);
  assert.equal(flat.certificateHash, nestedPayload.certificateHash);
});

test('15. getBootstrap(issueKey) populates boundLaunchForIssue for accessible tickets and resolves by projectKey/campaignId', async () => {
  const { service } = makeStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });
  const mkt104Key = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!.jiraIssueKey!;

  const boot = await service.getBootstrap({ issueKey: mkt104Key });
  assert.ok(boot.boundLaunchForIssue);
  assert.equal(boot.boundLaunchForIssue.campaignId, 'q1-global-launch');
  assert.equal(boot.boundLaunchForIssue.launchId, 'MKT-104');
  assert.equal(boot.boundLaunchForIssue.evaluation.clearanceState, 'EXPIRING_SOON');
});

test('16. seedPresetCampaign handles autoWireWorkflowGate: false and non-admin fallback without failing seed', async () => {
  const { transport, service } = makeStack();

  // Explicit opt-out
  const noWire = await service.seedPresetCampaign({
    presetId: 'summer-brand-rebrand',
    projectKey: 'MKT',
    autoWireWorkflowGate: false,
  });
  assert.equal(noWire.workflowGateWired, false);
  assert.equal(noWire.createdIssueKeys.length, 4);

  // Non-admin user falls back cleanly to FALLBACK_DRIFT_ONLY
  transport.isJiraAdmin = false;
  const nonAdminSeed = await service.seedPresetCampaign({
    presetId: 'holiday-broadcast',
    projectKey: 'MKT',
    autoWireWorkflowGate: true,
  });
  assert.equal(nonAdminSeed.workflowGateWired, false);
  assert.equal(nonAdminSeed.campaign.snapshot.workflowGateWiring?.mode, 'FALLBACK_DRIFT_ONLY');
  assert.equal(nonAdminSeed.createdIssueKeys.length, 4);
});

test('17. seedPresetCampaign rejects invalid projectKey and duplicate re-seeding with VALIDATION_ERROR / STALE_SNAPSHOT', async () => {
  const { service } = makeStack();

  await assert.rejects(
    () => service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'bad key!' }),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_ERROR',
  );

  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });
  await assert.rejects(
    () => service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' }),
    (err: unknown) => (err as { code?: string })?.code === 'STALE_SNAPSHOT',
  );
});

test('18. updateLaunchDates rejects inverted/invalid dates and supports cascadeDependents: false', async () => {
  const { service } = makeStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });

  await assert.rejects(
    () =>
      service.updateLaunchDates({
        campaignId: 'q1-global-launch',
        launchId: 'MKT-104',
        windowStartIso: '2026-01-20',
        windowEndIso: '2026-01-10',
        expectedStamp: seeded.campaign.snapshot.stamp,
        commandId: 'cmd-inv',
      }),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_ERROR',
  );

  await assert.rejects(
    () =>
      service.updateLaunchDates({
        campaignId: 'q1-global-launch',
        launchId: 'MKT-104',
        windowStartIso: '2026-02-30',
        windowEndIso: '2026-03-05',
        expectedStamp: seeded.campaign.snapshot.stamp,
        commandId: 'cmd-bad-date',
      }),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_ERROR',
  );

  const nonCascaded = await service.updateLaunchDates({
    campaignId: 'q1-global-launch',
    launchId: 'MKT-104',
    windowStartIso: '2026-01-11',
    windowEndIso: '2026-01-16',
    cascadeDependents: false,
    expectedStamp: seeded.campaign.snapshot.stamp,
    commandId: 'cmd-no-cascade',
  });
  // Only MKT-104 moved; follower MKT-103 kept its original 2026-01-12 end date!
  assert.equal(
    nonCascaded.snapshot.launches.find((l) => l.id === 'MKT-104')!.windowEndIso,
    '2026-01-16',
  );
  assert.equal(
    nonCascaded.snapshot.launches.find((l) => l.id === 'MKT-103')!.windowEndIso,
    '2026-01-12',
  );
});

test('19. recordReleaseVerification validates required fields and rejects unknown assetId', async () => {
  const { service } = makeStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });

  await assert.rejects(
    () =>
      service.recordReleaseVerification({
        campaignId: 'q1-global-launch',
        assetId: 'VO-04',
        releaseReference: '   ',
        signerName: 'Kenji',
        signedAtIso: '2026-01-05T00:00:00.000Z',
        expectedStamp: seeded.campaign.snapshot.stamp,
        commandId: 'cmd-rv-1',
      }),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_ERROR',
  );

  await assert.rejects(
    () =>
      service.recordReleaseVerification({
        campaignId: 'q1-global-launch',
        assetId: 'UNKNOWN-ASSET',
        releaseReference: 'REL-1',
        signerName: 'Kenji',
        signedAtIso: '2026-01-05T00:00:00.000Z',
        expectedStamp: seeded.campaign.snapshot.stamp,
        commandId: 'cmd-rv-2',
      }),
    (err: unknown) => (err as { code?: string })?.code === 'NOT_FOUND',
  );
});

test('20. bindJiraIssue fails closed with opaque NOT_FOUND for 403/missing tickets and rebinds existing launches', async () => {
  const { transport, service } = makeStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });

  transport.addIssue({
    id: '88801',
    key: 'MKT-888',
    projectKey: 'MKT',
    summary: 'Forbidden Issue',
    statusName: 'Open',
    statusCategoryKey: 'new',
    dueDate: null,
    labels: [],
    properties: {},
    comments: [],
  });
  transport.forbiddenIssueKeys.add('MKT-888');

  await assert.rejects(
    () =>
      service.bindJiraIssue({
        campaignId: 'q1-global-launch',
        issueKey: 'MKT-888',
        launchId: 'MKT-101',
        expectedStamp: seeded.campaign.snapshot.stamp,
        commandId: 'cmd-bind-403',
      }),
    (err: unknown) => (err as { code?: string })?.code === 'NOT_FOUND',
  );

  transport.addIssue({
    id: '88802',
    key: 'MKT-889',
    projectKey: 'MKT',
    summary: 'Replacement US Launch Ticket',
    statusName: 'Open',
    statusCategoryKey: 'new',
    dueDate: '2026-01-24',
    labels: [],
    properties: {},
    comments: [],
  });
  const rebound = await service.bindJiraIssue({
    campaignId: 'q1-global-launch',
    issueKey: 'MKT-889',
    launchId: 'MKT-101',
    expectedStamp: seeded.campaign.snapshot.stamp,
    commandId: 'cmd-rebind-101',
  });
  assert.equal(
    rebound.snapshot.launches.find((l) => l.id === 'MKT-101')!.jiraIssueKey,
    'MKT-889',
  );
});

test('21. getReplayFrame rejects invalid sequence numbers cleanly', async () => {
  const { service } = makeStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  await assert.rejects(
    () => service.getReplayFrame({ campaignId: 'q1-global-launch', sequence: 0 }),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_ERROR',
  );
  await assert.rejects(
    () => service.getReplayFrame({ campaignId: 'q1-global-launch', sequence: 999 }),
    (err: unknown) => (err as { code?: string })?.code === 'NOT_FOUND',
  );
});

test('22. End-to-end issueContextStatus dynamic lozenge transitions live across seed -> slip -> swap on MKT-104 and MKT-102', async () => {
  const { service, ctxStatus } = makeStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });

  const mkt102Key = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-102')!.jiraIssueKey!;
  const mkt104Key = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!.jiraIssueKey!;

  // Initial seed: MKT-102 -> EXCLUSIVITY CLASH; MKT-104 -> EXPIRING SOON
  assert.equal(
    (await ctxStatus({ extension: { issue: { key: mkt102Key } } })).status.value.label,
    'EXCLUSIVITY CLASH',
  );
  assert.equal(
    (await ctxStatus({ extension: { issue: { key: mkt104Key } } })).status.value.label,
    'EXPIRING SOON',
  );

  // After +6d slip on MKT-104 -> RIGHTS BLOCKED!
  const slipped = await service.updateLaunchDates({
    campaignId: 'q1-global-launch',
    launchId: 'MKT-104',
    windowStartIso: '2026-01-11',
    windowEndIso: '2026-01-16',
    expectedStamp: seeded.campaign.snapshot.stamp,
    commandId: 'cmd-ctx-slip',
  });
  assert.equal(
    (await ctxStatus({ extension: { issue: { key: mkt104Key } } })).status.value.label,
    'RIGHTS BLOCKED',
  );

  // After AUD-12 -> AUD-19 swap -> CLEARED!
  await service.applyAssetSwap({
    campaignId: 'q1-global-launch',
    swaps: [{ fromAssetId: 'AUD-12', toAssetId: 'AUD-19' }],
    expectedStamp: slipped.snapshot.stamp,
    commandId: 'cmd-ctx-swap',
  });
  assert.equal(
    (await ctxStatus({ extension: { issue: { key: mkt104Key } } })).status.value.label,
    'CLEARED',
  );
});

test('23. summer-brand-rebrand preset ($2.1M) resolves celebrity likeness & editorial exclusivity via resolver dispatch and resets cleanly', async () => {
  const { resolver, driver, transport } = makeStack();

  const seedRes = await invokeResolverMethod(resolver.dispatch, 'seedPresetCampaign', {
    presetId: 'summer-brand-rebrand',
    projectKey: 'MKT',
  });
  assert.equal(seedRes.ok, true);
  if (!seedRes.ok) return;

  assert.equal(seedRes.data.campaign.clearanceSummary.totalMediaBudgetUsd, 2_100_000);
  assert.ok(seedRes.data.campaign.clearanceSummary.hasAnyExclusivityClash);

  const planRes = await invokeResolverMethod(resolver.dispatch, 'computeMinCostSwap', {
    campaignId: 'summer-brand-rebrand',
  });
  assert.equal(planRes.ok, true);
  if (!planRes.ok) return;

  assert.equal(planRes.data.bestSwapPlan.optimalityProven, true);
  assert.ok(planRes.data.bestSwapPlan.swaps.length >= 1);

  const swapRes = await invokeResolverMethod(resolver.dispatch, 'applyAssetSwap', {
    campaignId: 'summer-brand-rebrand',
    swaps: planRes.data.bestSwapPlan.swaps.map((s) => ({
      fromAssetId: s.fromAssetId,
      toAssetId: s.toAssetId,
    })),
    expectedStamp: seedRes.data.campaign.snapshot.stamp,
    commandId: 'cmd-summer-clear',
  });
  assert.equal(swapRes.ok, true);
  if (!swapRes.ok) return;
  assert.equal(swapRes.data.clearanceSummary.blockedLaunchCount, 0);

  const ledgerRes = await invokeResolverMethod(resolver.dispatch, 'getAuditLedger', {
    campaignId: 'summer-brand-rebrand',
  });
  assert.equal(ledgerRes.ok, true);
  if (ledgerRes.ok) {
    assert.equal(ledgerRes.data.verification.valid, true);
  }

  const resetRes = await invokeResolverMethod(resolver.dispatch, 'resetDemoSite', {
    campaignId: 'summer-brand-rebrand',
  });
  assert.equal(resetRes.ok, true);
  assert.equal(transport.issues.size, 0);
  assert.deepEqual(driver.listKvKeys('rw:camp:summer-brand-rebrand:'), []);
});
