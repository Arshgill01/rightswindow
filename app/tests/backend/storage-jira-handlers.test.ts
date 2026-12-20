import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { NeedsAuthenticationError } from '@forge/api';
import type {
  AuditEventRecord,
  CampaignSnapshot,
  LaunchClearanceEvaluation,
} from '../../src/domain/rightswindow/types';
import {
  createIssueContextStatusHandler,
  resolveIssueContextLozenge,
} from '../../src/handlers/issueContextStatus';
import {
  createIssueUpdatedTriggerHandler,
} from '../../src/handlers/issueTrigger';
import {
  createJqlRightsBlockedLaunchesHandler,
  createJqlRightsUsingAssetHandler,
  MAX_JQL_ISSUE_KEYS,
} from '../../src/handlers/jqlFunctions';
import {
  CLEARANCE_PROPERTY_KEY,
  EXAMPLE_ISSUE_LABEL,
  EXAMPLE_ISSUE_PREFIX,
  isRightsWindowReceiptComment,
  JiraAdapter,
  RECEIPT_PROPERTY_KEY,
  WORKFLOW_VALIDATOR_RULE_KEY,
} from '../../src/services/jiraAdapter';
import {
  buildRedactionContext,
  redactAuditEvents,
  redactClearanceSummary,
  redactSnapshot,
  redactText,
  REDACTION_LABEL,
} from '../../src/services/redactionService';
import {
  computeManifestHash,
  computeRequestHash,
  generateStamp,
  RightsStore,
} from '../../src/storage/rightsStore';
import { InMemoryKvsDriver } from './helpers/inMemoryKvsDriver';
import { MockJiraTransport } from './helpers/mockJiraTransport';

function makeFixtureSnapshot(overrides?: Partial<CampaignSnapshot>): CampaignSnapshot {
  return {
    campaignId: 'q1-global-launch',
    name: 'Q1 Global Product Launch',
    description: 'Test campaign snapshot',
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
    isExample: true,
    revision: 1,
    stamp: 'st-rev-1',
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
        grants: [
          {
            id: 'gr-1',
            territories: ['EU', 'UK'],
            channels: ['PAID_SOCIAL', 'WEB'],
            validFromIso: '2026-01-01',
            validUntilIso: '2026-01-14',
          },
        ],
        exclusivityRestrictions: [],
        replacementCostUsd: 0,
      },
    ],
    deliverables: [
      {
        id: 'VID-EMEA-CUTDOWN',
        code: 'VID-EMEA-CUTDOWN',
        name: 'EMEA Cutdown Video',
        kind: 'SOCIAL_CUTDOWN',
        assetIds: ['AUD-12'],
      },
    ],
    launches: [
      {
        id: 'launch-de',
        launchCode: 'MKT-1',
        name: 'Germany Secret Launch',
        regionLabel: 'Germany (DACH)',
        jiraIssueId: '20101',
        jiraIssueKey: 'MKT-1',
        jiraSummary: 'Secret DACH Campaign',
        territories: ['DACH'],
        channels: ['PAID_SOCIAL'],
        windowStartIso: '2026-01-05',
        windowEndIso: '2026-01-10',
        mediaBudgetUsd: 400_000,
        deliverableIds: ['VID-EMEA-CUTDOWN'],
        dependsOnLaunchIds: [],
        competitorCategories: [],
        seededAgencyRiderText: 'Confidential rider for MKT-1',
      },
      {
        id: 'launch-uk',
        launchCode: 'MKT-10',
        name: 'UK Paid Social',
        regionLabel: 'United Kingdom',
        jiraIssueId: '20110',
        jiraIssueKey: 'MKT-10',
        jiraSummary: 'UK Paid Social Public',
        territories: ['UK'],
        channels: ['PAID_SOCIAL'],
        windowStartIso: '2026-01-05',
        windowEndIso: '2026-01-12',
        mediaBudgetUsd: 450_000,
        deliverableIds: ['VID-EMEA-CUTDOWN'],
        dependsOnLaunchIds: ['launch-de'],
        competitorCategories: [],
      },
    ],
    updatedAtIso: '2026-01-05T10:00:00.000Z',
    updatedByAccountId: 'acc-marketing-lead',
    ...overrides,
  };
}

function makeGenesisEvents(snapshot: CampaignSnapshot): AuditEventRecord[] {
  return [1, 2, 3, 4].map((seq) => ({
    sequence: seq,
    timestampIso: `2026-01-05T10:0${seq}:00.000Z`,
    actorAccountId: 'acc-marketing-lead',
    actorDisplayName: 'Maya Chen',
    actionType: seq === 1 ? 'CAMPAIGN_SEEDED' : 'LAUNCH_BOUND',
    summary: `Genesis frame #${seq} for MKT-1 and MKT-10`,
    snapshotRevision: seq === 4 ? snapshot.revision : 1,
    previousHash: seq === 1 ? 'GENESIS' : `hash-${seq - 1}`,
    eventHash: `hash-${seq}`,
    deltas: [
      {
        entityKind: 'LAUNCH',
        entityId: seq % 2 === 0 ? 'MKT-1' : 'MKT-10',
        field: 'status',
        after: 'BOUND',
      },
    ],
    snapshotAfter: { ...snapshot, revision: seq },
  }));
}

function makeSampleEvaluation(
  overrides?: Partial<LaunchClearanceEvaluation>,
): LaunchClearanceEvaluation {
  return {
    launchId: 'launch-de',
    launchCode: 'MKT-1',
    jiraIssueKey: 'MKT-1',
    clearanceState: 'BLOCKED_EXPIRED',
    isCleared: false,
    headroomDays: -2,
    earliestExpiryIso: '2026-01-14',
    earliestExpiryMs: Date.parse('2026-01-14T23:59:59.999Z'),
    mediaBudgetUsd: 400_000,
    mediaAtRiskUsd: 400_000,
    referencedDeliverableIds: ['VID-EMEA-CUTDOWN'],
    referencedAssetIds: ['AUD-12'],
    blockedAssetIds: ['AUD-12'],
    hasExclusivityClash: false,
    violations: [
      {
        id: 'v-1',
        kind: 'WINDOW_EXPIRED',
        severity: 'BLOCKING',
        launchId: 'launch-de',
        deliverableId: 'VID-EMEA-CUTDOWN',
        assetId: 'AUD-12',
        territory: 'DACH',
        channel: 'PAID_SOCIAL',
        requiredStartIso: '2026-01-05',
        requiredEndIso: '2026-01-16',
        grantValidUntilIso: '2026-01-14',
        uncoveredDays: 2,
        reason: 'AUD-12 expired on 2026-01-14 for MKT-1 (compare MKT-10)',
        witness: {
          launchId: 'launch-de',
          launchCode: 'MKT-1',
          deliverableChain: ['VID-EMEA-CUTDOWN'],
          assetId: 'AUD-12',
          assetCode: 'AUD-12',
          assetName: 'Pulse Synth Bed',
          formattedPath: 'MKT-1 -> VID-EMEA-CUTDOWN -> AUD-12',
        },
      },
    ],
    warnings: [],
    matrixCells: [],
    certificate: {
      version: 'rw-cert-v1',
      campaignId: 'q1-global-launch',
      launchId: 'launch-de',
      launchCode: 'MKT-1',
      jiraIssueKey: 'MKT-1',
      snapshotRevision: 1,
      evaluatedAtIso: '2026-01-05T10:00:00.000Z',
      decision: 'BLOCKED',
      clearanceState: 'BLOCKED_EXPIRED',
      checkedAssetIds: ['AUD-12'],
      violationCount: 1,
      earliestExpiryIso: '2026-01-14',
      earliestExpiryMs: Date.parse('2026-01-14T23:59:59.999Z'),
      canonicalPayload: '{"launchCode":"MKT-1"}',
      digestSha256: 'a'.repeat(64),
    },
    workflowGate: {
      launchAllowed: false,
      clearanceState: 'BLOCKED_EXPIRED',
      reason: 'MKT-1 blocked by AUD-12 expiry',
      earliestExpiryIso: '2026-01-14',
      earliestExpiryMs: Date.parse('2026-01-14T23:59:59.999Z'),
      blockedAssetCount: 1,
      mediaAtRiskUsd: 400_000,
      hasExclusivityClash: false,
      certificateHash: 'a'.repeat(64),
      snapshotRevision: 1,
      projectedAtIso: '2026-01-05T10:00:00.000Z',
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. RightsStore CAS, Content-Addressed Blobs, Ring Buffer & Full KVS GC
// ---------------------------------------------------------------------------

test('RightsStore seeds atomically, enforces optimistic CAS, and GCs 100% of KVS blobs & entities', async () => {
  const driver = new InMemoryKvsDriver();
  const store = new RightsStore(driver);
  const snap = makeFixtureSnapshot();
  const genesis = makeGenesisEvents(snap);

  const seeded = await store.seedCampaignAtomically({
    snapshot: snap,
    genesisEvents: genesis,
    createdByAccountId: 'acc-marketing-lead',
    jqlProjection: {
      blockedIssueKeys: ['MKT-1'],
      byAssetId: { 'AUD-12': ['MKT-1', 'MKT-10'] },
    },
  });

  assert.equal(seeded.head.revision, 1);
  assert.equal(seeded.meta.eventCount, 4);
  assert.equal((await store.listAuditEvents('q1-global-launch')).length, 4);

  // Stale stamp MUST fail with STALE_SNAPSHOT and NOT leak speculative blobs
  const blobCountBefore = driver.listKvKeys('rw:camp:q1-global-launch:manifest:').length;
  const nextSnap: CampaignSnapshot = { ...snap, revision: 2, stamp: 'st-rev-2', description: 'Updated' };
  await assert.rejects(
    () =>
      store.commitMutationAtomically({
        campaignId: 'q1-global-launch',
        expectedStamp: 'wrong-stale-stamp',
        nextSnapshot: nextSnap,
        events: [
          {
            ...genesis[3],
            sequence: 5,
            previousHash: 'hash-4',
            eventHash: 'hash-5',
            snapshotAfter: nextSnap,
          },
        ],
      }),
    (err: unknown) => (err as { code?: string })?.code === 'STALE_SNAPSHOT',
  );
  assert.equal(
    driver.listKvKeys('rw:camp:q1-global-launch:manifest:').length,
    blobCountBefore,
    'Speculative blob must be garbage-collected on CAS conflict',
  );

  // Valid CAS commit succeeds + records idempotent command
  const reqHash = computeRequestHash({ op: 'test' });
  await store.commitMutationAtomically({
    campaignId: 'q1-global-launch',
    expectedStamp: seeded.head.stamp,
    nextSnapshot: nextSnap,
    events: [
      {
        ...genesis[3],
        sequence: 5,
        previousHash: 'hash-4',
        eventHash: 'hash-5',
        snapshotAfter: nextSnap,
      },
    ],
    command: {
      commandId: 'cmd-1',
      requestHash: reqHash,
      resultSummary: { ok: true },
    },
  });

  const replayCheck = await store.checkIdempotentCommand('q1-global-launch', 'cmd-1', reqHash);
  assert.equal(replayCheck.hit, true);

  // Reusing same commandId with a different request payload MUST throw VALIDATION_ERROR
  await assert.rejects(
    () => store.checkIdempotentCommand('q1-global-launch', 'cmd-1', 'different-hash'),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_ERROR',
  );

  // Replay frame #2 hydrates exact snapshot from content-addressed blob
  const frame2 = await store.getAuditEventWithSnapshot('q1-global-launch', 2);
  assert.ok(frame2);
  assert.equal(frame2.snapshot.revision, 2);

  // Delete campaign -> 0 leftover campaign KVS blobs or custom entity records!
  const gc = await store.deleteCampaignData('q1-global-launch');
  assert.ok(gc.deletedManifestBlobs >= 4);
  assert.equal(gc.deletedEvents, 5);
  assert.equal(gc.deletedCommands, 1);

  assert.deepEqual(driver.listKvKeys('rw:camp:q1-global-launch:'), []);
  assert.deepEqual(driver.listKvKeys('rw:jql:camp:q1-global-launch'), []);
  assert.deepEqual(driver.listEntityKeys('rw-head'), []);
  assert.deepEqual(driver.listEntityKeys('rw-event'), []);
  assert.deepEqual(driver.listEntityKeys('rw-command'), []);
  assert.deepEqual(driver.listEntityKeys('rw-outbox'), []);
  assert.deepEqual(await store.getBlockedIssueKeysForJql(), []);
  assert.deepEqual(await store.getIssueKeysUsingAssetForJql('AUD-12'), []);
});

test('RightsStore transparently chunks oversized (>180 KiB) snapshots and GCs all chunks', async () => {
  const driver = new InMemoryKvsDriver();
  const store = new RightsStore(driver);
  const largeNote = 'X'.repeat(210_000);
  const bigSnap = makeFixtureSnapshot({ description: largeNote });
  const hash = computeManifestHash(bigSnap);

  await store.seedCampaignAtomically({
    snapshot: bigSnap,
    genesisEvents: [
      {
        sequence: 1,
        timestampIso: '2026-01-05T10:00:00.000Z',
        actorAccountId: 'acc-1',
        actorDisplayName: 'Tester',
        actionType: 'CAMPAIGN_SEEDED',
        summary: 'Seeded large campaign',
        snapshotRevision: 1,
        previousHash: 'GENESIS',
        eventHash: 'h1',
        deltas: [],
        snapshotAfter: bigSnap,
      },
    ],
    createdByAccountId: 'acc-1',
    jqlProjection: { blockedIssueKeys: [], byAssetId: {} },
  });

  const chunkKeys = driver.listKvKeys(`rw:camp:q1-global-launch:manifest:${hash}:chunk:`);
  assert.ok(chunkKeys.length >= 2, 'Oversized snapshot must be transparently chunked');

  const loaded = await store.loadCampaign('q1-global-launch');
  assert.equal(loaded?.snapshot.description.length, 210_000);

  const gc = await store.deleteCampaignData('q1-global-launch');
  assert.ok(gc.deletedManifestChunks >= 2);
  assert.deepEqual(driver.listKvKeys('rw:camp:q1-global-launch:'), []);
});

test('RightsStore ring-buffers rw-command entries to stay bounded below 240 KiB', async () => {
  const driver = new InMemoryKvsDriver();
  const store = new RightsStore(driver);
  let snap = makeFixtureSnapshot();
  await store.seedCampaignAtomically({
    snapshot: snap,
    genesisEvents: makeGenesisEvents(snap),
    createdByAccountId: 'acc-1',
    jqlProjection: { blockedIssueKeys: [], byAssetId: {} },
  });

  for (let i = 1; i <= 105; i += 1) {
    const prevStamp = snap.stamp;
    snap = { ...snap, revision: snap.revision + 1, stamp: generateStamp() };
    await store.commitMutationAtomically({
      campaignId: 'q1-global-launch',
      expectedStamp: prevStamp,
      nextSnapshot: snap,
      events: [],
      command: {
        commandId: `cmd-${i}`,
        requestHash: `req-${i}`,
        resultSummary: { i },
      },
    });
  }

  const meta = await store.getMeta('q1-global-launch');
  assert.ok(meta);
  assert.equal(meta.commandRing.length, 96, 'Command ring must cap at 96 entries');
  assert.equal(driver.listEntityKeys('rw-command').length, 96, 'Evicted commands must be GCd');
  assert.equal(meta.commandRing.includes('cmd-1'), false);
  assert.equal(meta.commandRing.includes('cmd-105'), true);
});

// ---------------------------------------------------------------------------
// 2. Word-Boundary Redaction Service (Never .split().join()!)
// ---------------------------------------------------------------------------

test('RedactionService uses word-boundary regexes so MKT-1 never corrupts MKT-10', () => {
  const snap = makeFixtureSnapshot();
  const ctx = buildRedactionContext(snap, {
    'MKT-1': {
      issueId: '',
      issueKey: 'MKT-1',
      summary: REDACTION_LABEL,
      statusName: 'Restricted',
      statusCategoryKey: 'undefined',
      dueDate: null,
      accessible: false,
      errorCode: 'FORBIDDEN',
    },
    'MKT-10': {
      issueId: '20110',
      issueKey: 'MKT-10',
      summary: 'UK Paid Social Public',
      statusName: 'In Review',
      statusCategoryKey: 'indeterminate',
      dueDate: '2026-01-12',
      accessible: true,
    },
  });

  // Core word-boundary check: MKT-1 redacted, MKT-10 and MKT-104 preserved intact!
  const scrubbed = redactText('Blocked launches: MKT-1, MKT-10, MKT-104 (id 20101)', ctx);
  assert.equal(
    scrubbed,
    'Blocked launches: [Restricted Launch], MKT-10, MKT-104 (id [Restricted Launch])',
  );

  const redactedSnap = redactSnapshot(snap, ctx);
  const de = redactedSnap.launches.find((l) => l.id === 'launch-de')!;
  const uk = redactedSnap.launches.find((l) => l.id === 'launch-uk')!;

  assert.equal(de.jiraIssueId, undefined, 'Private jiraIssueId must be stripped');
  assert.equal(de.jiraIssueKey, REDACTION_LABEL);
  assert.equal(de.jiraSummary, REDACTION_LABEL);
  assert.equal(de.name, REDACTION_LABEL);
  assert.equal(de.seededAgencyRiderText, REDACTION_LABEL);
  assert.equal(de.mediaBudgetUsd, 400_000, 'Dollar exposure must be preserved');

  assert.equal(uk.jiraIssueKey, 'MKT-10');
  assert.equal(uk.jiraIssueId, '20110');

  // Witness path preserves deliverable & asset while scrubbing restricted key
  const evalSummary = redactClearanceSummary(
    {
      campaignId: 'q1-global-launch',
      snapshotRevision: 1,
      evaluatedAtIso: '2026-01-05T10:00:00.000Z',
      totalLaunchCount: 2,
      clearedLaunchCount: 1,
      blockedLaunchCount: 1,
      expiringSoonLaunchCount: 0,
      totalMediaBudgetUsd: 850_000,
      protectedMediaUsd: 450_000,
      mediaAtRiskUsd: 400_000,
      hasAnyExclusivityClash: false,
      launchEvaluations: { 'launch-de': makeSampleEvaluation() },
      assetUsageIndex: {},
    },
    ctx,
  );
  assert.equal(evalSummary.blockedLaunchCount, 1);
  assert.equal(evalSummary.mediaAtRiskUsd, 400_000);
  assert.equal(
    evalSummary.launchEvaluations['launch-de'].violations[0].witness.formattedPath,
    '[Restricted Launch] -> VID-EMEA-CUTDOWN -> AUD-12',
  );
  assert.equal(
    evalSummary.launchEvaluations['launch-de'].violations[0].reason,
    'AUD-12 expired on 2026-01-14 for [Restricted Launch] (compare MKT-10)',
  );

  // Audit event redaction keeps MKT-10 intact
  const redactedEvents = redactAuditEvents(makeGenesisEvents(snap), ctx);
  assert.ok(redactedEvents[0].summary.includes('[Restricted Launch]'));
  assert.ok(redactedEvents[0].summary.includes('MKT-10'));
  assert.equal(redactedEvents[0].summary.includes('MKT-1 '), false);
});

// ---------------------------------------------------------------------------
// 3. JiraAdapter: Auto-Wired Gate, Non-Admin Fallback, Receipt-Safe Reset & Auth
// ---------------------------------------------------------------------------

test('JiraAdapter auto-wires rw-clearance-gate for admins and gracefully falls back for non-admins & team-managed', async () => {
  const transport = new MockJiraTransport();
  const jira = new JiraAdapter(transport);

  // Admin on classic editable workflow -> AUTO_WIRED with exact Jira v3 forge:expression-validator schema
  const wired = await jira.autoWireWorkflowGate('MKT');
  assert.equal(wired.mode, 'AUTO_WIRED');
  assert.equal(wired.transitionName, 'Approve Launch');
  assert.equal(transport.attachedValidators.length, 1);
  assert.equal(transport.attachedValidators[0].ruleKey, 'forge:expression-validator');
  assert.ok(transport.attachedValidators[0].parameters?.key?.includes('rw-clearance-gate'));
  assert.equal(transport.attachedValidators[0].parameters?.config, '{}');
  assert.equal(transport.attachedValidators[0].parameters?.disabled, 'false');
  assert.equal(transport.attachedValidators[0].parameters?.tag, '');

  // Re-running is idempotent and sees validator already attached
  const secondRun = await jira.autoWireWorkflowGate('MKT');
  assert.equal(secondRun.mode, 'AUTO_WIRED');
  assert.equal(transport.attachedValidators.length, 1);

  // Non-admin -> graceful FALLBACK_DRIFT_ONLY (never throws!)
  transport.isJiraAdmin = false;
  const nonAdmin = await jira.autoWireWorkflowGate('MKT');
  assert.equal(nonAdmin.mode, 'FALLBACK_DRIFT_ONLY');
  assert.match(nonAdmin.message, /drift alarms/i);

  // Editable Team-managed project -> AUTO_WIRED via projectAndIssueTypes (modern Jira Cloud v3!)
  transport.isJiraAdmin = true;
  transport.addProject({
    id: '10002',
    key: 'TMP',
    name: 'Team Managed',
    style: 'next-gen',
    projectTypeKey: 'business',
    issueTypes: [{ id: '10200', name: 'Task' }],
    workflowName: 'TMP Team Workflow',
    workflowEditable: true,
  });
  const teamManaged = await jira.autoWireWorkflowGate('TMP');
  assert.equal(teamManaged.mode, 'AUTO_WIRED');

  // Read-only system workflow 'jira' -> graceful MANUAL_REQUIRED
  transport.addProject({
    id: '10003',
    key: 'SYS',
    name: 'System Workflow',
    style: 'classic',
    projectTypeKey: 'software',
    issueTypes: [{ id: '10300', name: 'Task' }],
    workflowName: 'jira',
    workflowEditable: false,
  });
  const readOnlyWf = await jira.autoWireWorkflowGate('SYS');
  assert.equal(readOnlyWf.mode, 'MANUAL_REQUIRED');
});

test('JiraAdapter receipt-safe deleteOrUnbindIssues deletes receipt-only example issues and preserves human-commented issues', async () => {
  const transport = new MockJiraTransport();
  const jira = new JiraAdapter(transport);
  const snap = makeFixtureSnapshot();

  // Issue 1: [RightsWindow Example] with RightsWindow receipt comment ONLY -> MUST DELETE!
  transport.addIssue({
    id: '20101',
    key: 'MKT-1',
    projectKey: 'MKT',
    summary: `${EXAMPLE_ISSUE_PREFIX} Germany Paid Social`,
    statusName: 'In Review',
    statusCategoryKey: 'indeterminate',
    dueDate: '2026-01-10',
    labels: [EXAMPLE_ISSUE_LABEL],
    properties: { [CLEARANCE_PROPERTY_KEY]: { isCleared: 'false' } },
    comments: [],
  });
  const receipt = await jira.postClearanceReceiptComment({
    campaignId: 'q1-global-launch',
    launch: snap.launches[0],
    evaluation: makeSampleEvaluation(),
    eventLabel: 'Seeded Campaign',
  });
  assert.equal(receipt.ok, true);
  assert.equal(
    isRightsWindowReceiptComment(transport.issues.get('MKT-1')!.comments[0]),
    true,
  );

  // Issue 2: [RightsWindow Example] with a REAL HUMAN comment -> MUST PRESERVE & UNBIND!
  transport.addIssue({
    id: '20110',
    key: 'MKT-10',
    projectKey: 'MKT',
    summary: `${EXAMPLE_ISSUE_PREFIX} UK Paid Social`,
    statusName: 'In Review',
    statusCategoryKey: 'indeterminate',
    dueDate: '2026-01-12',
    labels: [EXAMPLE_ISSUE_LABEL],
    properties: { [CLEARANCE_PROPERTY_KEY]: { isCleared: 'true' } },
    comments: [
      {
        id: '999',
        body: {
          type: 'doc',
          version: 1,
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Legal approved Q1 spot!' }] }],
        },
        properties: [],
      },
    ],
  });

  const res = await jira.deleteOrUnbindIssues(snap);
  assert.deepEqual(res.deletedIssueKeys, ['MKT-1']);
  assert.deepEqual(res.unboundIssueKeys, ['MKT-10']);
  assert.equal(transport.issues.has('MKT-1'), false, 'Receipt-only example issue must be deleted');
  assert.equal(transport.issues.has('MKT-10'), true, 'Human-commented issue must be preserved');
  assert.equal(
    CLEARANCE_PROPERTY_KEY in transport.issues.get('MKT-10')!.properties,
    false,
    'Clearance property must be stripped on preserved issue',
  );
  assert.ok(RECEIPT_PROPERTY_KEY === 'com.rightswindow.receipt');
});

test('JiraAdapter rethrows NeedsAuthenticationError without swallowing consent errors', async () => {
  const transport = new MockJiraTransport();
  transport.needsAuth = true;
  const jira = new JiraAdapter(transport);

  await assert.rejects(() => jira.getCurrentUser(), NeedsAuthenticationError);
  await assert.rejects(() => jira.autoWireWorkflowGate('MKT'), NeedsAuthenticationError);
});

// ---------------------------------------------------------------------------
// 4. 5-Tier Dynamic Issue Context Lozenge
// ---------------------------------------------------------------------------

test('issueContextStatus enforces strict 5-tier priority (RIGHTS BLOCKED -> EXCLUSIVITY CLASH -> EXPIRING SOON -> UNVERIFIED -> CLEARED)', async () => {
  const nowMs = Date.parse('2026-01-12T12:00:00.000Z');
  const baseGate = {
    launchAllowed: true,
    clearanceState: 'CLEARED' as const,
    reason: 'Cleared',
    earliestExpiryIso: '2026-03-01',
    earliestExpiryMs: Date.parse('2026-03-01T23:59:59.999Z'),
    blockedAssetCount: 0,
    mediaAtRiskUsd: 0,
    hasExclusivityClash: false,
    certificateHash: 'h',
    snapshotRevision: 1,
    projectedAtIso: '2026-01-05T00:00:00.000Z',
  };

  // Tier 1: RIGHTS BLOCKED (expired / territory / channel / revoked / live clock expired)
  assert.equal(
    resolveIssueContextLozenge(
      { clearanceState: 'BLOCKED_EXPIRED', isCleared: 'false', hasExclusivityClash: 'true', gate: { ...baseGate, launchAllowed: false } },
      nowMs,
    ).status.value.label,
    'RIGHTS BLOCKED',
  );
  assert.equal(
    resolveIssueContextLozenge(
      {
        clearanceState: 'CLEARED',
        isCleared: 'true',
        hasExclusivityClash: 'false',
        gate: { ...baseGate, earliestExpiryMs: Date.parse('2026-01-10T23:59:59.999Z') },
      },
      nowMs,
    ).status.value.label,
    'RIGHTS BLOCKED',
  );

  // Tier 2: EXCLUSIVITY CLASH (takes priority over UNVERIFIED / EXPIRING SOON)
  assert.equal(
    resolveIssueContextLozenge(
      {
        clearanceState: 'UNKNOWN_MISSING_RELEASE',
        isCleared: 'false',
        hasExclusivityClash: 'true',
        gate: { ...baseGate, launchAllowed: false, hasExclusivityClash: true },
      },
      nowMs,
    ).status.value.label,
    'EXCLUSIVITY CLASH',
  );

  // Tier 3: EXPIRING SOON
  assert.equal(
    resolveIssueContextLozenge(
      {
        clearanceState: 'EXPIRING_SOON',
        isCleared: 'true',
        hasExclusivityClash: 'false',
        gate: { ...baseGate, earliestExpiryMs: Date.parse('2026-01-14T23:59:59.999Z') },
      },
      nowMs,
    ).status.value.label,
    'EXPIRING SOON',
  );

  // Tier 4: UNVERIFIED (missing release or missing gate)
  assert.equal(
    resolveIssueContextLozenge(
      {
        clearanceState: 'UNKNOWN_MISSING_RELEASE',
        isCleared: 'false',
        hasExclusivityClash: 'false',
        gate: { ...baseGate, launchAllowed: false },
      },
      nowMs,
    ).status.value.label,
    'UNVERIFIED',
  );
  assert.equal(resolveIssueContextLozenge(null, nowMs).status.value.label, 'UNVERIFIED');

  // Tier 5: CLEARED
  const cleared = resolveIssueContextLozenge(
    { clearanceState: 'CLEARED', isCleared: 'true', hasExclusivityClash: 'false', gate: baseGate },
    nowMs,
  );
  assert.equal(cleared.status.value.label, 'CLEARED');
  assert.equal(cleared.status.value.type, 'success');

  // Handler fails closed to UNVERIFIED on 403/missing property
  const transport = new MockJiraTransport();
  transport.forbiddenIssueKeys.add('MKT-99');
  const handler = createIssueContextStatusHandler(new JiraAdapter(transport), () => nowMs);
  const res = await handler({ extension: { issue: { key: 'MKT-99' } } });
  assert.equal(res.status.value.label, 'UNVERIFIED');
});

// ---------------------------------------------------------------------------
// 5. JQL Functions: Injection Rejection & <= 900 Cap
// ---------------------------------------------------------------------------

test('JQL functions reject injection inputs and enforce <= 900 key cap', async () => {
  const driver = new InMemoryKvsDriver();
  const store = new RightsStore(driver);

  // Seed 950 blocked keys to verify <= 900 cap
  const manyKeys = Array.from({ length: 950 }, (_, i) => `MKT-${i + 1}`);
  await store.seedCampaignAtomically({
    snapshot: makeFixtureSnapshot(),
    genesisEvents: makeGenesisEvents(makeFixtureSnapshot()),
    createdByAccountId: 'acc-1',
    jqlProjection: {
      blockedIssueKeys: [...manyKeys, 'BAD KEY INJECTION'],
      byAssetId: { 'AUD-12': ['MKT-103', 'MKT-104', 'invalid"; DROP TABLE'] },
    },
  });

  const blockedHandler = createJqlRightsBlockedLaunchesHandler(store);
  const blockedRes = await blockedHandler({ clause: { operator: 'in' } });
  assert.ok('jql' in blockedRes);
  const matchedKeys = blockedRes.jql.match(/MKT-\d+/g) ?? [];
  assert.equal(matchedKeys.length, MAX_JQL_ISSUE_KEYS);
  assert.equal(blockedRes.jql.includes('INJECTION'), false);

  const usingHandler = createJqlRightsUsingAssetHandler(store);
  const validRes = await usingHandler({ clause: { operator: 'in', arguments: ['AUD-12'] } });
  assert.deepEqual(validRes, { jql: 'issuekey in (MKT-103, MKT-104)' });

  const notInEmpty = await usingHandler({ clause: { operator: 'not in', arguments: ['NO-MATCH'] } });
  assert.deepEqual(notInEmpty, { jql: 'issuekey is not EMPTY' });

  // Injection payloads MUST be rejected with { error }
  const maliciousInputs = [
    'AUD-12" OR project = SECRET',
    "AUD-12' OR 1=1",
    'AUD-12) OR (issuetype = Bug',
    'AUD-12; delete',
    '../etc/passwd',
    '   ',
    'A'.repeat(65),
  ];
  for (const bad of maliciousInputs) {
    const res = await usingHandler({ clause: { operator: 'in', arguments: [bad] } });
    assert.ok('error' in res, `Malicious assetId "${bad}" must be rejected`);
  }
});

// ---------------------------------------------------------------------------
// 6. Changelog-Filtered Drift Trigger & Deduplication
// ---------------------------------------------------------------------------

test('issueTrigger fast-exits on irrelevant edits (0 KVS reads) and deduplicates repeated drift events', async () => {
  const driver = new InMemoryKvsDriver();
  const store = new RightsStore(driver);
  const snap = makeFixtureSnapshot();

  await store.seedCampaignAtomically({
    snapshot: snap,
    genesisEvents: makeGenesisEvents(snap),
    createdByAccountId: 'acc-1',
    jqlProjection: { blockedIssueKeys: ['MKT-1'], byAssetId: {} },
  });

  const trigger = createIssueUpdatedTriggerHandler({ store });

  // Non-relevant changelog edit (e.g. description / labels) -> 0 KVS reads!
  driver.resetMetrics();
  const ignored = await trigger({
    issue: { key: 'MKT-1' },
    changelog: {
      items: [{ field: 'description', fromString: 'old', toString: 'new' }],
    },
  });
  assert.equal(ignored.ignored, true);
  assert.equal(ignored.reason, 'NO_RELEVANT_CHANGELOG');
  assert.equal(driver.getReadCount, 0, 'Fast-exit must perform 0 KVS reads');

  // Real due-date slip -> records DRIFT_DETECTED audit event & alert
  const firstDrift = await trigger({
    issue: { key: 'MKT-1', fields: { duedate: '2026-01-16' } },
    changelog: {
      items: [{ field: 'duedate', fromString: '2026-01-10', toString: '2026-01-16' }],
    },
  });
  assert.equal(firstDrift.driftRecorded, true);
  assert.equal(firstDrift.driftKind, 'DUE_DATE_SLIP');
  assert.equal(firstDrift.eventSequence, 5);

  // Duplicate identical trigger -> suppressed (zero duplicate drift spam!)
  const dupDrift = await trigger({
    issue: { key: 'MKT-1', fields: { duedate: '2026-01-16' } },
    changelog: {
      items: [{ field: 'duedate', fromString: '2026-01-10', toString: '2026-01-16' }],
    },
  });
  assert.equal(dupDrift.ignored, true);
  assert.equal(dupDrift.reason, 'DUPLICATE_DRIFT');
  assert.equal((await store.listDriftAlerts('q1-global-launch')).length, 1);
});

// ---------------------------------------------------------------------------
// 7. Manifest Workflow Validator Jira Expression Verification (0 .getTime()!)
// ---------------------------------------------------------------------------

test('rw-clearance-gate Jira Expression in manifest.yml has 0 .getTime()/.toISOString() calls and evaluates all 4 gate states', () => {
  const manifestPath = path.resolve(process.cwd(), 'manifest.yml');
  const manifestRaw = fs.readFileSync(manifestPath, 'utf8');

  const exprMatch = manifestRaw.match(
    /key:\s*rw-clearance-gate[\s\S]*?expression:\s*>-\n([\s\S]*?)\n\s+errorMessage:/,
  );
  assert.ok(exprMatch, 'rw-clearance-gate expression must exist in app/manifest.yml');
  const expr = exprMatch[1]
    .split('\n')
    .map((line) => line.trim())
    .join(' ');

  assert.equal(expr.includes('.getTime('), false, 'Jira Expression MUST NOT use .getTime()');
  assert.equal(expr.includes('.toISOString('), false, 'Jira Expression MUST NOT use .toISOString()');
  assert.ok(expr.includes('new Date(gate.earliestExpiryMs) <= new Date()'));

  // Evaluate exact Jira Expression semantics across all 4 gate states using JS VM function
  const evalGate = (clr: unknown) => {
    const body = `${expr.replace(/(^|\s)let /g, '$1const ').replace(/;(\s*clr == null)/, '; return$1')}`;
    const fn = new Function('issue', body);
    return fn({ properties: { [CLEARANCE_PROPERTY_KEY]: clr } });
  };

  // State 1: Unbound issue (clr == null) -> PASS (true)
  assert.equal(evalGate(null), true);

  // State 2: Bound issue with missing gate -> BLOCK (string)
  const missingGate = evalGate({ campaignId: 'c1' });
  assert.equal(typeof missingGate, 'string');
  assert.match(String(missingGate), /RightsWindow BLOCK/);

  // State 3: Bound issue with launchAllowed: false -> BLOCK (string with reason)
  const blockedGate = evalGate({
    gate: { launchAllowed: false, reason: 'AUD-12 expired in DACH Paid Social' },
  });
  assert.equal(blockedGate, 'RightsWindow BLOCK: AUD-12 expired in DACH Paid Social');

  // State 4a: Cleared issue whose earliestExpiryMs is in the past -> BLOCK (live clock fail-closed!)
  const expiredGate = evalGate({
    gate: {
      launchAllowed: true,
      reason: 'Cleared',
      earliestExpiryMs: Date.now() - 86_400_000,
      earliestExpiryIso: '2026-01-14',
    },
  });
  assert.equal(typeof expiredGate, 'string');
  assert.match(String(expiredGate), /asset rights expired/);

  // State 4b: Cleared issue whose earliestExpiryMs is in the future -> PASS (true)
  const validGate = evalGate({
    gate: {
      launchAllowed: true,
      reason: 'Cleared',
      earliestExpiryMs: Date.now() + 30 * 86_400_000,
      earliestExpiryIso: '2099-06-30',
    },
  });
  assert.equal(validGate, true);
});
