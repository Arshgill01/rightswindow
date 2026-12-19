import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  AuditEventRecord,
  CampaignSnapshot,
  DriftAlertSummary,
  LaunchClearanceEvaluation,
  MinCostSwapPlan,
  RightsRiderAuditResult,
  SlipSimulationResult,
  StagedRemediationDraft,
} from '../../src/domain/rightswindow/types';
import {
  createIssueContextStatusHandler,
  resolveIssueContextLozenge,
} from '../../src/handlers/issueContextStatus';
import { createIssueUpdatedTriggerHandler } from '../../src/handlers/issueTrigger';
import {
  createJqlRightsBlockedLaunchesHandler,
  createJqlRightsUsingAssetHandler,
} from '../../src/handlers/jqlFunctions';
import {
  CLEARANCE_PROPERTY_KEY,
  EXAMPLE_ISSUE_LABEL,
  EXAMPLE_ISSUE_PREFIX,
  isRightsWindowReceiptComment,
  JiraAdapter,
  RECEIPT_PROPERTY_KEY,
} from '../../src/services/jiraAdapter';
import {
  buildRedactionContext,
  redactDriftAlerts,
  redactMinCostSwapPlan,
  redactRiderAuditResult,
  redactSlipSimulation,
  redactStagedDrafts,
  redactText,
  REDACTION_LABEL,
} from '../../src/services/redactionService';
import {
  computeTopologyHash,
  generateStamp,
  RightsStore,
  type RwOutboxEntity,
} from '../../src/storage/rightsStore';
import { InMemoryKvsDriver } from './helpers/inMemoryKvsDriver';
import { MockJiraTransport } from './helpers/mockJiraTransport';

function makeSnapshot(campaignId: string, projectKey: string, issueKey: string): CampaignSnapshot {
  return {
    campaignId,
    name: `Campaign ${campaignId}`,
    description: 'Edge case test',
    projectKey,
    isExample: true,
    revision: 1,
    stamp: `st-${campaignId}-1`,
    referenceDateIso: '2026-01-05',
    brandCategories: ['AUTOMOTIVE'],
    assets: [
      {
        id: 'AUD-12',
        code: 'AUD-12',
        name: 'Pulse Synth Bed',
        kind: 'AUDIO_TRACK',
        roleTag: 'HERO_AUDIO_BED',
        licensor: 'Pulse Audio',
        releaseStatus: 'SIGNED_VERIFIED',
        grants: [],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
      },
    ],
    deliverables: [
      {
        id: 'VID-1',
        code: 'VID-1',
        name: 'Hero Video',
        kind: 'HERO_VIDEO',
        assetIds: ['AUD-12'],
      },
    ],
    launches: [
      {
        id: `launch-${campaignId}`,
        launchCode: issueKey,
        name: `Launch (Secret) [Q1] + $400K`,
        regionLabel: 'DACH',
        jiraIssueId: '90001',
        jiraIssueKey: issueKey,
        jiraSummary: 'Project (Alpha) [Q1] + $400K Launch',
        territories: ['DACH'],
        channels: ['PAID_SOCIAL'],
        windowStartIso: '2026-01-05',
        windowEndIso: '2026-01-10',
        mediaBudgetUsd: 400_000,
        deliverableIds: ['VID-1'],
        dependsOnLaunchIds: [],
        competitorCategories: [],
      },
    ],
    updatedAtIso: '2026-01-05T10:00:00.000Z',
    updatedByAccountId: 'acc-owner',
  };
}

function makeGenesis(snap: CampaignSnapshot): AuditEventRecord[] {
  return [
    {
      sequence: 1,
      timestampIso: '2026-01-05T10:00:00.000Z',
      actorAccountId: 'acc-owner',
      actorDisplayName: 'Owner',
      actionType: 'CAMPAIGN_SEEDED',
      summary: `Seeded ${snap.campaignId}`,
      snapshotRevision: 1,
      previousHash: 'GENESIS',
      eventHash: `hash-${snap.campaignId}-1`,
      deltas: [],
      snapshotAfter: snap,
    },
  ];
}

test('RightsStore multi-campaign isolation preserves second campaign JQL index when deleting first', async () => {
  const driver = new InMemoryKvsDriver();
  const store = new RightsStore(driver);

  const s1 = makeSnapshot('camp-a', 'MKT', 'MKT-101');
  const s2 = makeSnapshot('camp-b', 'BRD', 'BRD-201');

  await store.seedCampaignAtomically({
    snapshot: s1,
    genesisEvents: makeGenesis(s1),
    createdByAccountId: 'acc-owner',
    jqlProjection: {
      blockedIssueKeys: ['MKT-101'],
      byAssetId: { 'AUD-12': ['MKT-101'] },
    },
  });
  await store.seedCampaignAtomically({
    snapshot: s2,
    genesisEvents: makeGenesis(s2),
    createdByAccountId: 'acc-owner',
    jqlProjection: {
      blockedIssueKeys: ['BRD-201'],
      byAssetId: { 'AUD-12': ['BRD-201'] },
    },
  });

  assert.deepEqual(await store.getBlockedIssueKeysForJql(), ['BRD-201', 'MKT-101']);
  assert.deepEqual(await store.getIssueKeysUsingAssetForJql('AUD-12'), ['BRD-201', 'MKT-101']);

  await store.deleteCampaignData('camp-a');

  assert.deepEqual(await store.getBlockedIssueKeysForJql(), ['BRD-201']);
  assert.deepEqual(await store.getIssueKeysUsingAssetForJql('AUD-12'), ['BRD-201']);
  assert.equal(await store.lookupIssueBinding('MKT-101'), undefined);
  assert.equal((await store.lookupIssueBinding('BRD-201'))?.campaignId, 'camp-b');
});

test('RightsStore topology hash ignores stamp/revision/workflowGateWiring and tracks structural changes', () => {
  const base = makeSnapshot('camp-1', 'MKT', 'MKT-101');
  const cosmetic: CampaignSnapshot = {
    ...base,
    revision: 9,
    stamp: 'st-different',
    updatedAtIso: '2026-02-01T00:00:00.000Z',
    workflowGateWiring: {
      mode: 'AUTO_WIRED',
      message: 'Wired',
      checkedAtIso: '2026-02-01T00:00:00.000Z',
    },
  };
  const structural: CampaignSnapshot = {
    ...base,
    launches: base.launches.map((l) => ({ ...l, windowEndIso: '2026-01-16' })),
  };

  assert.equal(computeTopologyHash(base), computeTopologyHash(cosmetic));
  assert.notEqual(computeTopologyHash(base), computeTopologyHash(structural));
});

test('RightsStore tracks outbox status transitions, failed count, and coordinator RBAC', async () => {
  const driver = new InMemoryKvsDriver();
  const store = new RightsStore(driver);
  const snap = makeSnapshot('camp-out', 'MKT', 'MKT-101');

  await store.seedCampaignAtomically({
    snapshot: snap,
    genesisEvents: makeGenesis(snap),
    createdByAccountId: 'acc-owner',
    jqlProjection: { blockedIssueKeys: [], byAssetId: {} },
  });

  assert.equal(await store.isCoordinator('camp-out', 'acc-owner'), true);
  assert.equal(await store.isCoordinator('camp-out', 'acc-random-user'), false);
  assert.equal(await store.isCoordinator('camp-out', ''), false);

  const outboxItem: RwOutboxEntity = {
    stamp: 'st-2',
    status: 'PENDING',
    payload: {
      outboxId: 'ob-1',
      campaignId: 'camp-out',
      kind: 'PROJECT_CLEARANCE_PROPERTY',
      issueKey: 'MKT-101',
      createdAtIso: '2026-01-05T10:01:00.000Z',
      updatedAtIso: '2026-01-05T10:01:00.000Z',
      attempts: 0,
    },
  };

  const nextSnap: CampaignSnapshot = { ...snap, revision: 2, stamp: generateStamp() };
  await store.commitMutationAtomically({
    campaignId: 'camp-out',
    expectedStamp: snap.stamp,
    nextSnapshot: nextSnap,
    events: [],
    outboxItems: [outboxItem],
  });

  assert.equal(await store.countFailedOutbox('camp-out'), 0);
  await store.updateOutboxStatus('camp-out', 'ob-1', 'FAILED', 'HTTP 503');
  assert.equal(await store.countFailedOutbox('camp-out'), 1);
  await store.updateOutboxStatus('camp-out', 'ob-1', 'SUCCEEDED');
  assert.equal(await store.countFailedOutbox('camp-out'), 0);
});

test('RightsStore appendAuditEventAtomically rejects stale expectedStamp with STALE_SNAPSHOT', async () => {
  const driver = new InMemoryKvsDriver();
  const store = new RightsStore(driver);
  const snap = makeSnapshot('camp-cas', 'MKT', 'MKT-101');
  await store.seedCampaignAtomically({
    snapshot: snap,
    genesisEvents: makeGenesis(snap),
    createdByAccountId: 'acc-owner',
    jqlProjection: { blockedIssueKeys: [], byAssetId: {} },
  });

  await assert.rejects(
    () =>
      store.appendAuditEventAtomically({
        campaignId: 'camp-cas',
        expectedStamp: 'wrong-stamp',
        event: {
          sequence: 2,
          timestampIso: '2026-01-05T10:02:00.000Z',
          actorAccountId: 'acc-owner',
          actorDisplayName: 'Owner',
          actionType: 'DRAFT_STAGED',
          summary: 'Staged draft',
          snapshotRevision: 1,
          previousHash: 'hash-camp-cas-1',
          eventHash: 'hash-camp-cas-2',
          deltas: [],
        },
      }),
    (err: unknown) => (err as { code?: string })?.code === 'STALE_SNAPSHOT',
  );
});

test('JiraAdapter discoverCompatibleProjects prioritizes business projects and skips archived/subtask-only projects', async () => {
  const transport = new MockJiraTransport();
  transport.addProject({
    id: '10010',
    key: 'ARC',
    name: 'Archived Project',
    style: 'classic',
    projectTypeKey: 'business',
    archived: true,
    issueTypes: [{ id: '1', name: 'Task' }],
  });
  transport.addProject({
    id: '10011',
    key: 'SUB',
    name: 'Subtask Only',
    style: 'classic',
    projectTypeKey: 'business',
    issueTypes: [{ id: '2', name: 'Sub-task', subtask: true }],
  });
  transport.addProject({
    id: '10012',
    key: 'ENG',
    name: 'Engineering Software',
    style: 'classic',
    projectTypeKey: 'software',
    issueTypes: [{ id: '3', name: 'Story', supportsDueDate: false }],
  });

  const jira = new JiraAdapter(transport);
  const result = await jira.discoverCompatibleProjects();

  assert.deepEqual(
    result.projects.map((p) => p.key),
    ['MKT', 'ENG'],
    'Business project MKT must sort ahead of software project ENG',
  );
  assert.equal(result.projects[0].supportsDueDate, true);
  assert.equal(result.projects[1].supportsDueDate, false);
  assert.ok(result.filteredNotes.some((n) => n.includes('ARC')));
  assert.ok(result.filteredNotes.some((n) => n.includes('SUB')));
});

test('JiraAdapter createExampleIssues falls back to individual POSTs when bulk create fails', async () => {
  const transport = new MockJiraTransport();
  transport.failBulkCreate = true;
  const jira = new JiraAdapter(transport);
  const snap = makeSnapshot('camp-bulk', 'MKT', 'MKT-101');

  const created = await jira.createExampleIssues({
    projectKey: 'MKT',
    issueTypeId: '10100',
    supportsDueDate: true,
    campaignName: snap.name,
    launches: snap.launches,
  });

  assert.equal(Object.keys(created).length, 1);
  const rec = created['launch-camp-bulk'];
  assert.ok(rec.issueKey.startsWith('MKT-'));
  assert.ok(rec.summary.startsWith(EXAMPLE_ISSUE_PREFIX));
  assert.ok(transport.issues.has(rec.issueKey));
});

test('JiraAdapter getIssuesLiveStatus handles JQL 400 fallback with exact 403/404 fail-closed status', async () => {
  const transport = new MockJiraTransport();
  transport.simulateJql400OnForbidden = true;
  transport.addIssue({
    id: '30001',
    key: 'MKT-101',
    projectKey: 'MKT',
    summary: 'Public Launch',
    statusName: 'In Review',
    statusCategoryKey: 'indeterminate',
    dueDate: '2026-01-10',
    labels: [],
    properties: {},
    comments: [],
  });
  transport.addIssue({
    id: '30002',
    key: 'MKT-102',
    projectKey: 'MKT',
    summary: 'Secret Launch',
    statusName: 'In Review',
    statusCategoryKey: 'indeterminate',
    dueDate: '2026-01-12',
    labels: [],
    properties: {},
    comments: [],
  });
  transport.forbiddenIssueKeys.add('MKT-102');

  const jira = new JiraAdapter(transport);
  const statuses = await jira.getIssuesLiveStatus(['MKT-101', 'MKT-102', 'MKT-999']);

  assert.equal(statuses['MKT-101'].accessible, true);
  assert.equal(statuses['MKT-102'].accessible, false);
  assert.equal(statuses['MKT-102'].errorCode, 'FORBIDDEN');
  assert.equal(statuses['MKT-102'].issueId, '');
  assert.equal(statuses['MKT-999'].accessible, false);
  assert.equal(statuses['MKT-999'].errorCode, 'NOT_FOUND');
});

test('JiraAdapter deleteOrUnbindIssues NEVER deletes non-example campaign issues and detects receipt via ADF text or property', async () => {
  const transport = new MockJiraTransport();
  const jira = new JiraAdapter(transport);
  const prodSnap = makeSnapshot('prod-camp', 'MKT', 'MKT-501');
  prodSnap.isExample = false;

  transport.addIssue({
    id: '50001',
    key: 'MKT-501',
    projectKey: 'MKT',
    summary: `${EXAMPLE_ISSUE_PREFIX} Production Ticket`,
    statusName: 'In Review',
    statusCategoryKey: 'indeterminate',
    dueDate: '2026-01-10',
    labels: [EXAMPLE_ISSUE_LABEL],
    properties: { [CLEARANCE_PROPERTY_KEY]: { isCleared: 'true' } },
    comments: [],
  });

  const res = await jira.deleteOrUnbindIssues(prodSnap);
  assert.deepEqual(res.deletedIssueKeys, []);
  assert.deepEqual(res.unboundIssueKeys, ['MKT-501']);
  assert.equal(transport.issues.has('MKT-501'), true, 'Production issue must NEVER be deleted');
  assert.equal(CLEARANCE_PROPERTY_KEY in transport.issues.get('MKT-501')!.properties, false);

  // Verify receipt detector works for both property marker AND ADF text marker
  assert.equal(
    isRightsWindowReceiptComment({ properties: [{ key: RECEIPT_PROPERTY_KEY, value: {} }] }),
    true,
  );
  assert.equal(
    isRightsWindowReceiptComment({
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: `[${RECEIPT_PROPERTY_KEY} | rev:1]` }] }],
      },
    }),
    true,
  );
  assert.equal(
    isRightsWindowReceiptComment({
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Looks good to legal!' }] }],
      },
    }),
    false,
  );
});

test('RedactionService escapes regex metacharacters in summaries and scrubs all artifact types cleanly', () => {
  const snap = makeSnapshot('camp-rx', 'MKT', 'MKT-77');
  const ctx = buildRedactionContext(snap, {
    'MKT-77': {
      issueId: '',
      issueKey: 'MKT-77',
      summary: REDACTION_LABEL,
      statusName: 'Restricted',
      statusCategoryKey: 'undefined',
      dueDate: null,
      accessible: false,
      errorCode: 'FORBIDDEN',
    },
  });

  const summary = redactText(
    'Slip on Project (Alpha) [Q1] + $400K Launch (MKT-77) leaves MKT-770 intact',
    ctx,
  );
  assert.equal(
    summary,
    'Slip on [Restricted Launch] ([Restricted Launch]) leaves MKT-770 intact',
  );

  const drift: DriftAlertSummary[] = [
    {
      eventSequence: 2,
      eventHash: 'h2',
      issueKey: 'MKT-77',
      launchId: 'launch-camp-rx',
      launchCode: 'MKT-77',
      driftKind: 'DUE_DATE_SLIP',
      mediaAtRiskUsd: 400_000,
      summary: 'MKT-77 slipped past Jan 14',
      detectedAtIso: '2026-01-06T00:00:00.000Z',
    },
  ];
  const scrubbedDrifts = redactDriftAlerts(drift, ctx);
  assert.equal(scrubbedDrifts[0].issueKey, REDACTION_LABEL);
  assert.equal(scrubbedDrifts[0].launchCode, REDACTION_LABEL);
  assert.equal(scrubbedDrifts[0].mediaAtRiskUsd, 400_000);
  assert.equal(scrubbedDrifts[0].summary, '[Restricted Launch] slipped past Jan 14');

  const draft: StagedRemediationDraft[] = [
    {
      draftId: 'dr-1',
      campaignId: 'camp-rx',
      status: 'PENDING',
      remediationType: 'ASSET_SWAP',
      verificationMode: 'SWAP_OPTIMAL_VERIFIED',
      executable: true,
      rationale: 'Swap AUD-12 to restore MKT-77',
      issueKey: 'MKT-77',
      targetLaunchIds: ['launch-camp-rx'],
      swaps: [],
      carveOuts: [
        {
          launchId: 'launch-camp-rx',
          launchCode: 'MKT-77',
          territory: 'DACH',
          channel: 'PAID_SOCIAL',
          mediaLossUsd: 400_000,
          reason: 'MKT-77 blocked',
          blockingAssetIds: ['AUD-12'],
        },
      ],
      releaseAssetIds: [],
      totalSwapCostUsd: 1200,
      mediaProtectedUsd: 400_000,
      pinnedSnapshotRevision: 1,
      stagedByAccountId: 'acc-1',
      stagedByDisplayName: 'Maya',
      stagedAtIso: '2026-01-06T00:00:00.000Z',
    },
  ];
  const scrubbedDrafts = redactStagedDrafts(draft, ctx);
  assert.equal(scrubbedDrafts[0].issueKey, REDACTION_LABEL);
  assert.equal(scrubbedDrafts[0].rationale, 'Swap AUD-12 to restore [Restricted Launch]');
  assert.equal(scrubbedDrafts[0].carveOuts[0].launchCode, REDACTION_LABEL);

  const plan: MinCostSwapPlan = {
    campaignId: 'camp-rx',
    snapshotRevision: 1,
    targetLaunchIds: ['launch-camp-rx'],
    initialBlockedLaunchIds: ['launch-camp-rx'],
    initialMediaAtRiskUsd: 400_000,
    bestSwapPlan: {
      status: 'OPTIMAL',
      optimalityProven: true,
      exploredStates: 3,
      swaps: [],
      totalSwapCostUsd: 1200,
      restoredLaunchIds: ['launch-camp-rx'],
      remainingBlockedLaunchIds: [],
      mediaProtectedUsd: 400_000,
      netSavingsUsd: 398_800,
      roiMultiple: 333,
      summary: 'Restores MKT-77 for $1,200',
    },
    bestCarveOutPlan: {
      status: 'OPTIMAL',
      slices: [draft[0].carveOuts[0]],
      totalMediaLossUsd: 400_000,
      preservedMediaUsd: 0,
      summary: 'Carve-out drops MKT-77',
    },
    recommendedStrategy: 'ASSET_SWAP',
    comparisonSummary: 'Swap protects MKT-77 ($400,000)',
  };
  const scrubbedPlan = redactMinCostSwapPlan(plan, ctx);
  assert.equal(scrubbedPlan.comparisonSummary, 'Swap protects [Restricted Launch] ($400,000)');

  const slip: SlipSimulationResult = {
    campaignId: 'camp-rx',
    snapshotRevision: 1,
    anchorLaunchId: 'launch-camp-rx',
    anchorLaunchCode: 'MKT-77',
    slipDays: 6,
    cascadeDependents: true,
    affectedLaunchIds: ['launch-camp-rx'],
    newlyBlockedLaunchIds: ['launch-camp-rx'],
    alreadyBlockedLaunchIds: [],
    stillClearedLaunchIds: [],
    totalMediaAtRiskUsd: 400_000,
    newlyExposedMediaUsd: 400_000,
    tripwireAssets: [
      {
        assetId: 'AUD-12',
        assetCode: 'AUD-12',
        assetName: 'Pulse Synth Bed',
        expiryIso: '2026-01-14',
        triggeredLaunchIds: ['launch-camp-rx'],
        triggeredLaunchCodes: ['MKT-77'],
        exposedMediaUsd: 400_000,
        primaryViolationKind: 'WINDOW_EXPIRED',
        witnessPath: 'MKT-77 -> VID-1 -> AUD-12',
      },
    ],
    launchDeltas: [],
    recommendedSwapPlan: plan,
    summary: 'MKT-77 blocked after +6d',
  };
  const scrubbedSlip = redactSlipSimulation(slip, ctx);
  assert.equal(scrubbedSlip.anchorLaunchCode, REDACTION_LABEL);
  assert.equal(scrubbedSlip.tripwireAssets[0].witnessPath, '[Restricted Launch] -> VID-1 -> AUD-12');

  const rider: RightsRiderAuditResult = {
    campaignId: 'camp-rx',
    snapshotRevision: 1,
    launchKeyOrId: 'MKT-77',
    riderSourceText: 'Amendment for MKT-77',
    validClauseCount: 1,
    unparsedOrInvalidClauseCount: 0,
    clauseFindings: [],
    beforeClearedLaunchCount: 1,
    afterClearedLaunchCount: 0,
    beforeMediaAtRiskUsd: 0,
    afterMediaAtRiskUsd: 400_000,
    deltaMediaAtRiskUsd: 400_000,
    newlyBlockedLaunchIds: ['launch-camp-rx'],
    newlyClearedLaunchIds: [],
    launchDeltas: [],
    recommendedSwapPlan: plan,
    summary: 'Rider breaks MKT-77',
  };
  const scrubbedRider = redactRiderAuditResult(rider, ctx);
  assert.equal(scrubbedRider.launchKeyOrId, REDACTION_LABEL);
  assert.equal(scrubbedRider.summary, 'Rider breaks [Restricted Launch]');
});

test('issueContextStatus handles live EXPIRING_SOON threshold, all blocked kinds, and missing issueKey', async () => {
  const nowMs = Date.parse('2026-01-11T00:00:00.000Z');
  const gateBase = {
    launchAllowed: true,
    clearanceState: 'CLEARED' as const,
    reason: 'Cleared',
    earliestExpiryIso: '2026-01-14',
    earliestExpiryMs: Date.parse('2026-01-14T23:59:59.999Z'), // 4 days out -> EXPIRING SOON
    blockedAssetCount: 0,
    mediaAtRiskUsd: 0,
    hasExclusivityClash: false,
    certificateHash: 'h',
    snapshotRevision: 1,
    projectedAtIso: '2026-01-05T00:00:00.000Z',
  };

  assert.equal(
    resolveIssueContextLozenge(
      { clearanceState: 'CLEARED', isCleared: 'true', hasExclusivityClash: 'false', gate: gateBase },
      nowMs,
    ).status.value.label,
    'EXPIRING SOON',
  );
  assert.equal(
    resolveIssueContextLozenge(
      {
        clearanceState: 'LICENSE_REVOKED',
        isCleared: 'false',
        hasExclusivityClash: 'false',
        gate: { ...gateBase, launchAllowed: false },
      },
      nowMs,
    ).status.value.label,
    'RIGHTS BLOCKED',
  );
  assert.equal(
    resolveIssueContextLozenge(
      {
        clearanceState: 'BLOCKED_TERRITORY',
        isCleared: 'false',
        hasExclusivityClash: 'false',
        gate: { ...gateBase, launchAllowed: false },
      },
      nowMs,
    ).status.value.label,
    'RIGHTS BLOCKED',
  );
  assert.equal(
    resolveIssueContextLozenge(
      {
        clearanceState: 'BLOCKED_CHANNEL',
        isCleared: 'false',
        hasExclusivityClash: 'false',
        gate: { ...gateBase, launchAllowed: false },
      },
      nowMs,
    ).status.value.label,
    'RIGHTS BLOCKED',
  );

  const handler = createIssueContextStatusHandler(new JiraAdapter(new MockJiraTransport()), () => nowMs);
  assert.equal((await handler({})).status.value.label, 'UNVERIFIED');
});

test('jqlFunctions validate argument arity, not-in operator, and empty sets cleanly', async () => {
  const store = new RightsStore(new InMemoryKvsDriver());
  const blocked = createJqlRightsBlockedLaunchesHandler(store);
  const usingAsset = createJqlRightsUsingAssetHandler(store);

  assert.deepEqual(await blocked({ clause: { operator: 'in' } }), { jql: 'issuekey is EMPTY' });
  assert.deepEqual(await blocked({ clause: { operator: 'not in' } }), {
    jql: 'issuekey is not EMPTY',
  });

  const zeroArgs = await usingAsset({ clause: { operator: 'in', arguments: [] } });
  assert.ok('error' in zeroArgs);

  const twoArgs = await usingAsset({ clause: { operator: 'in', arguments: ['AUD-12', 'AUD-19'] } });
  assert.ok('error' in twoArgs);
});

test('issueTrigger records STATUS_UNVERIFIED_TRANSITION for blocked launches and ignores cleared Done transitions & no-ops', async () => {
  const driver = new InMemoryKvsDriver();
  const store = new RightsStore(driver);
  const snap = makeSnapshot('camp-tr', 'MKT', 'MKT-301');

  await store.seedCampaignAtomically({
    snapshot: snap,
    genesisEvents: makeGenesis(snap),
    createdByAccountId: 'acc-owner',
    jqlProjection: { blockedIssueKeys: ['MKT-301'], byAssetId: {} },
  });

  let mockCleared = false;
  const trigger = createIssueUpdatedTriggerHandler({
    store,
    evaluateLaunch: () =>
      ({
        clearanceState: mockCleared ? 'CLEARED' : 'UNKNOWN_MISSING_RELEASE',
        isCleared: mockCleared,
        mediaAtRiskUsd: mockCleared ? 0 : 400_000,
      }) as LaunchClearanceEvaluation,
  });

  // No-op changelog (from === to) -> 0 KVS reads!
  driver.resetMetrics();
  const noop = await trigger({
    issue: { key: 'MKT-301' },
    changelog: { items: [{ field: 'status', fromString: 'In Review', toString: 'In Review' }] },
  });
  assert.equal(noop.reason, 'NO_RELEVANT_CHANGELOG');
  assert.equal(driver.getReadCount, 0);

  // Unbound issue -> ignored cleanly
  const unbound = await trigger({
    issue: { key: 'OTHER-99' },
    changelog: { items: [{ field: 'duedate', fromString: '2026-01-10', toString: '2026-01-20' }] },
  });
  assert.equal(unbound.reason, 'UNBOUND_ISSUE');

  // Blocked launch moved to Done -> records STATUS_UNVERIFIED_TRANSITION
  const statusDrift = await trigger({
    issue: {
      key: 'MKT-301',
      fields: { status: { name: 'Launched', statusCategory: { key: 'done' } } },
    },
    changelog: { items: [{ field: 'status', fromString: 'In Review', toString: 'Launched' }] },
  });
  assert.equal(statusDrift.driftRecorded, true);
  assert.equal(statusDrift.driftKind, 'STATUS_UNVERIFIED_TRANSITION');

  // Cleared launch moved to Done -> NO drift!
  mockCleared = true;
  const clearedMove = await trigger({
    issue: {
      key: 'MKT-301',
      fields: { status: { name: 'Done', statusCategory: { key: 'done' } } },
    },
    changelog: { items: [{ field: 'status', fromString: 'In Review', toString: 'Done' }] },
  });
  assert.equal(clearedMove.ignored, true);
  assert.equal(clearedMove.reason, 'NO_DRIFT_DETECTED');
});
