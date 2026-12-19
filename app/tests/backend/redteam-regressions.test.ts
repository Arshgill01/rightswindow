import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { NeedsAuthenticationError } from '@forge/api';
import { createRightsActions } from '../../src/actions/rightsActions';
import {
  auditRightsRider as runAuditRightsRider,
  createPresetCampaign,
} from '../../src/domain/rightswindow';
import { createIssueContextStatusHandler } from '../../src/handlers/issueContextStatus';
import { createJqlRightsUsingAssetHandler } from '../../src/handlers/jqlFunctions';
import { JiraAdapter } from '../../src/services/jiraAdapter';
import { REDACTION_LABEL } from '../../src/services/redactionService';
import { RightsCommandService } from '../../src/services/rightsCommandService';
import { RightsStore } from '../../src/storage/rightsStore';
import { InMemoryKvsDriver } from './helpers/inMemoryKvsDriver';
import { MockJiraTransport } from './helpers/mockJiraTransport';

function createStack() {
  const driver = new InMemoryKvsDriver();
  const transport = new MockJiraTransport();
  const store = new RightsStore(driver);
  const jira = new JiraAdapter(transport);
  const service = new RightsCommandService(store, jira);
  const actions = createRightsActions(service);
  service.setMcpExecutor(actions.executeToolByKey);
  return { driver, transport, store, jira, service, actions };
}

// ---------------------------------------------------------------------------
// RW-P0-1: Atomic CAS eventCount on rw-head + notExists on rw-event/rw-command
// ---------------------------------------------------------------------------

test('[RW-P0-1] TOCTOU head vs delayed meta.eventCount never overwrites audit event #5 and preserves 6/6 SHA-256 chain', async () => {
  const driver = new InMemoryKvsDriver();
  const transport = new MockJiraTransport();
  const store = new RightsStore(driver);
  const jira = new JiraAdapter(transport);
  const service = new RightsCommandService(store, jira);

  const campaignId = 'q1-global-launch';
  const seeded = await service.seedPresetCampaign({
    presetId: campaignId,
    projectKey: 'MKT',
  });

  // Pause cmd1 right after transact() commits rw-head (before meta.eventCount updates)
  let releaseMetaWrite!: () => void;
  let metaPaused = false;
  const metaGate = new Promise<void>((resolve) => {
    releaseMetaWrite = resolve;
  });
  const origSet = driver.set.bind(driver);
  let armPause = true;
  driver.set = async <T>(key: string, value: T): Promise<void> => {
    if (armPause && key === `rw:camp:${campaignId}:meta`) {
      armPause = false;
      metaPaused = true;
      await metaGate;
    }
    return origSet(key, value);
  };

  const cmd1Promise = service.updateLaunchDates({
    campaignId,
    launchId: 'MKT-104',
    windowStartIso: '2026-01-05',
    windowEndIso: '2026-01-12',
    cascadeDependents: false,
    expectedStamp: seeded.campaign.snapshot.stamp,
    commandId: 'toctou-cmd-1',
  });

  for (let i = 0; i < 50 && !metaPaused; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(metaPaused, true, 'cmd1 should be paused right before writing meta');

  // Second concurrent mutation sees new rw-head.stamp + atomic rw-head.eventCount=5
  const midHead = await service.getCampaignHeadStatus({ campaignId });
  await service.updateLaunchDates({
    campaignId,
    launchId: 'MKT-104',
    windowStartIso: '2026-01-05',
    windowEndIso: '2026-01-13',
    cascadeDependents: false,
    expectedStamp: midHead.stamp,
    commandId: 'toctou-cmd-2',
  });

  // Even after cmd1 resumes and writes stale meta.eventCount=5, rw-head.eventCount=6 stays authoritative
  releaseMetaWrite();
  await cmd1Promise;

  const headAfter = await store.getHead(campaignId);
  assert.equal(headAfter?.eventCount, 6);

  const verification = await service.verifyAuditChain({ campaignId });
  assert.equal(verification.valid, true);
  assert.equal(verification.checkedEventCount, 6);
  assert.equal(verification.failures.length, 0);
});

test('[RW-P0-1] commitMutationAtomically rejects overwriting an existing rw-event sequence via notExists condition', async () => {
  const { store, service } = createStack();
  const campaignId = 'q1-global-launch';
  await service.seedPresetCampaign({ presetId: campaignId, projectKey: 'MKT' });
  const loaded = await store.loadCampaign(campaignId);
  assert.ok(loaded);
  const existingEvents = await store.listAuditEvents(campaignId);
  const duplicateSeqEvent = existingEvents[existingEvents.length - 1];

  await assert.rejects(
    () =>
      store.commitMutationAtomically({
        campaignId,
        expectedStamp: loaded.head.stamp,
        nextSnapshot: { ...loaded.snapshot, revision: loaded.snapshot.revision + 1, stamp: 'st_dup_evt' },
        events: [duplicateSeqEvent],
      }),
    (err: unknown) => (err as { code?: string })?.code === 'STALE_SNAPSHOT',
  );
});

// ---------------------------------------------------------------------------
// RW-P0-2: auditRightsRider SLIP_LAUNCH_DATE 403 existence/financial oracle
// ---------------------------------------------------------------------------

test('[RW-P0-2] auditRightsRider & audit-rights-rider return identical fail-closed outputs for restricted vs nonexistent SLIP_LAUNCH_DATE targets', async () => {
  const { transport, service, actions } = createStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });
  const mkt104Key = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!.jiraIssueKey!;
  transport.forbiddenIssueKeys.add(mkt104Key);

  // Action-level zero oracle
  const [actRestricted, actFake] = await Promise.all([
    actions.auditRightsRiderAction({
      campaignId: 'q1-global-launch',
      riderSummary: 'Probe restricted launch',
      amendmentsJson: JSON.stringify([
        { id: 'p1', kind: 'SLIP_LAUNCH_DATE', clauseText: 'Slip launch', launchId: mkt104Key, slipDays: 6 },
      ]),
    }),
    actions.auditRightsRiderAction({
      campaignId: 'q1-global-launch',
      riderSummary: 'Probe fake launch',
      amendmentsJson: JSON.stringify([
        { id: 'p1', kind: 'SLIP_LAUNCH_DATE', clauseText: 'Slip launch', launchId: 'NONEXIST-999', slipDays: 6 },
      ]),
    }),
  ]);
  assert.deepEqual(actRestricted, actFake);
  assert.equal(actRestricted.validClauseCount, 0);
  assert.equal(actRestricted.deltaMediaAtRiskUsd, 0);

  // RPC-level zero oracle (identical NOT_FOUND error message/code)
  let errRestricted: { code?: string; message?: string } | undefined;
  let errFake: { code?: string; message?: string } | undefined;
  try {
    await service.auditRightsRider({
      campaignId: 'q1-global-launch',
      riderSourceText: 'Probe',
      amendments: [
        { id: 'p1', kind: 'SLIP_LAUNCH_DATE', clauseText: 'Slip', launchId: mkt104Key, slipDays: 6 },
      ],
    });
  } catch (e) {
    errRestricted = e as { code?: string; message?: string };
  }
  try {
    await service.auditRightsRider({
      campaignId: 'q1-global-launch',
      riderSourceText: 'Probe',
      amendments: [
        { id: 'p1', kind: 'SLIP_LAUNCH_DATE', clauseText: 'Slip', launchId: 'NONEXIST-999', slipDays: 6 },
      ],
    });
  } catch (e) {
    errFake = e as { code?: string; message?: string };
  }
  assert.equal(errRestricted?.code, 'NOT_FOUND');
  assert.equal(errRestricted?.code, errFake?.code);
  assert.equal(errRestricted?.message, errFake?.message);
});

// ---------------------------------------------------------------------------
// RW-P0-3: Prototype property lookups in JQL & RightsStore
// ---------------------------------------------------------------------------

test('[RW-P0-3] rightsUsingAsset and lookupIssueBinding guard Object.prototype keys safely without TypeError', async () => {
  const { store, service } = createStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });
  const jqlAsset = createJqlRightsUsingAssetHandler(store);

  for (const key of ['constructor', 'toString', 'valueOf', 'prototype', 'hasOwnProperty']) {
    const res = await jqlAsset({ clause: { operator: 'in', arguments: [key] } });
    assert.deepEqual(res, { jql: 'issuekey is EMPTY' });
    assert.equal(await store.lookupIssueBinding(key), undefined);
  }
  const protoRes = await jqlAsset({ clause: { operator: 'in', arguments: ['__proto__'] } });
  assert.ok('error' in protoRes);
  assert.equal(await store.lookupIssueBinding('__proto__'), undefined);
});

// ---------------------------------------------------------------------------
// RW-P0-DOCS & RW-P2-1: Skill files & manifest rw-clearance-gate
// ---------------------------------------------------------------------------

test('[RW-P0-DOCS & RW-P2-1] Skill docs and manifest rw-clearance-gate match deployed agent name, Admin MCP path, and null-safe reason', () => {
  const appDir = fs.existsSync(path.join(process.cwd(), 'manifest.yml'))
    ? process.cwd()
    : path.resolve(process.cwd(), 'app');
  const repoRoot = path.resolve(appDir, '..');

  const extSkill = fs.readFileSync(path.join(repoRoot, 'skills', 'external-mcp-skill', 'SKILL.md'), 'utf8');
  assert.ok(extSkill.includes('Apps → Sites → `<your-site>` → Connected apps → RightsWindow'));
  assert.ok(extSkill.includes('Details → Tools → Expose tools to MCP-compatible apps'));
  assert.equal(extSkill.includes('Atlassian Rovo MCP Server'), false);

  const rovoSkill = fs.readFileSync(
    path.join(appDir, 'skills', 'rightswindow-clearance-skill', 'SKILL.md'),
    'utf8',
  );
  assert.ok(rovoSkill.includes('RightsWindow Campaign Advisor'));
  assert.equal(rovoSkill.includes('Clearance Officer'), false);

  const manifest = fs.readFileSync(path.join(appDir, 'manifest.yml'), 'utf8');
  assert.ok(manifest.includes("gate.reason || 'open RightsWindow Studio'"));
  assert.ok(manifest.includes('eventCount:\n            type: integer'));
});

// ---------------------------------------------------------------------------
// RW-P1-1: Missing/blank commandId & expectedStamp validation across mutating RPCs
// ---------------------------------------------------------------------------

test('[RW-P1-1] All 6 mutating RPCs reject missing/blank commandId or expectedStamp with VALIDATION_ERROR', async () => {
  const { service } = createStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });
  const campaignId = 'q1-global-launch';
  const expectValidation = (err: unknown) =>
    (err as { code?: string })?.code === 'VALIDATION_ERROR';

  await assert.rejects(
    () =>
      service.applyAssetSwap({
        campaignId,
        swaps: [{ fromAssetId: 'AUD-12', toAssetId: 'AUD-19' }],
        expectedStamp: '   ',
        commandId: '',
      }),
    expectValidation,
  );
  await assert.rejects(
    () =>
      service.recordReleaseVerification({
        campaignId,
        assetId: 'VO-04',
        releaseReference: 'REF',
        signerName: 'Legal',
        signedAtIso: '2026-01-06T00:00:00.000Z',
        expectedStamp: undefined as unknown as string,
        commandId: undefined as unknown as string,
      }),
    expectValidation,
  );
  await assert.rejects(
    () =>
      service.updateLaunchDates({
        campaignId,
        launchId: 'MKT-104',
        windowStartIso: '2026-01-05',
        windowEndIso: '2026-01-10',
        expectedStamp: undefined as unknown as string,
        commandId: undefined as unknown as string,
      }),
    expectValidation,
  );
  await assert.rejects(
    () =>
      service.applyStagedDraft({
        campaignId,
        draftId: 'dr-1',
        action: 'DISMISS',
        expectedStamp: undefined as unknown as string,
        commandId: undefined as unknown as string,
      }),
    expectValidation,
  );
  await assert.rejects(
    () =>
      service.bindJiraIssue({
        campaignId,
        issueKey: 'MKT-101',
        launchId: 'MKT-101',
        expectedStamp: undefined as unknown as string,
        commandId: undefined as unknown as string,
      }),
    expectValidation,
  );
  await assert.rejects(
    () =>
      service.unbindJiraIssue({
        campaignId,
        launchId: 'MKT-101',
        expectedStamp: undefined as unknown as string,
        commandId: undefined as unknown as string,
      }),
    expectValidation,
  );
});

// ---------------------------------------------------------------------------
// RW-P1-2 & RW-P1-6: CSV injection neutralization & bindJiraIssue.createNewLaunch validation
// ---------------------------------------------------------------------------

test('[RW-P1-2] exportClearancePacket CSV neutralizes leading whitespace, tab, CR, LF, and formula prefixes', async () => {
  const { transport, service } = createStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });
  const payloads = ['=CMD|" /C calc"!A0', '+1+1', '-2+3', '@SUM(1+1)', '\t=1+1', '\r=1+1', '\n=1+1', ' =1+1'];
  let stamp = seeded.campaign.snapshot.stamp;

  for (let i = 0; i < payloads.length; i += 1) {
    const key = `MKT-80${i}`;
    transport.addIssue({
      id: `880${i}`,
      key,
      projectKey: 'MKT',
      summary: `Formula ${i}`,
      statusName: 'In Review',
      statusCategoryKey: 'indeterminate',
      dueDate: '2026-01-10',
      labels: [],
      properties: {},
      comments: [],
    });
    const bound = await service.bindJiraIssue({
      campaignId: 'q1-global-launch',
      issueKey: key,
      createNewLaunch: {
        launchCode: payloads[i],
        name: `CSV Test ${i}`,
        regionLabel: 'US',
        territories: ['US'],
        channels: ['WEB'],
        windowStartIso: '2026-01-05',
        windowEndIso: '2026-01-10',
        mediaBudgetUsd: 1000,
        deliverableIds: ['VID-HERO-60S'],
      },
      expectedStamp: stamp,
      commandId: `csv-formula-${i}`,
    });
    stamp = bound.snapshot.stamp;
  }

  const csv = await service.exportClearancePacket({
    campaignId: 'q1-global-launch',
    format: 'csv',
  });
  for (const payload of payloads) {
    const rawUnescaped = `"${payload.replace(/"/g, '""')}"`;
    const safeNeutralized = `"'${payload.replace(/"/g, '""')}"`;
    assert.equal(csv.content.includes(rawUnescaped), false, `Unescaped formula cell: ${JSON.stringify(payload)}`);
    assert.equal(csv.content.includes(safeNeutralized), true, `Missing neutralized cell: ${JSON.stringify(payload)}`);
  }
});

test('[RW-P1-6] bindJiraIssue.createNewLaunch rejects negative/NaN/Infinity budgets, inverted dates, self/unknown cycles, and proto keys', async () => {
  const { transport, service } = createStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });
  const head = await service.getCampaignHeadStatus({ campaignId: 'q1-global-launch' });
  const expectValidation = (err: unknown) =>
    (err as { code?: string })?.code === 'VALIDATION_ERROR';

  const cases: Array<{
    key: string;
    launchCode?: string;
    budget: number;
    start: string;
    end: string;
    deps?: string[];
  }> = [
    { key: 'MKT-910', budget: -100, start: '2026-01-05', end: '2026-01-10' },
    { key: 'MKT-911', budget: Number.NaN, start: '2026-01-05', end: '2026-01-10' },
    { key: 'MKT-912', budget: Number.POSITIVE_INFINITY, start: '2026-01-05', end: '2026-01-10' },
    { key: 'MKT-913', budget: 1000, start: '2026-01-20', end: '2026-01-10' },
    { key: 'MKT-914', budget: 1000, start: '2026-01-05', end: '2026-01-10', deps: ['MKT-914'] },
    { key: 'MKT-915', budget: 1000, start: '2026-01-05', end: '2026-01-10', deps: ['UNKNOWN-DEP'] },
    { key: 'MKT-916', launchCode: '__proto__', budget: 1000, start: '2026-01-05', end: '2026-01-10' },
    { key: 'MKT-917', launchCode: 'constructor', budget: 1000, start: '2026-01-05', end: '2026-01-10' },
    { key: 'MKT-918', launchCode: 'prototype', budget: 1000, start: '2026-01-05', end: '2026-01-10' },
  ];

  for (const c of cases) {
    transport.addIssue({
      id: `id-${c.key}`,
      key: c.key,
      projectKey: 'MKT',
      summary: c.key,
      statusName: 'In Review',
      statusCategoryKey: 'indeterminate',
      dueDate: '2026-01-10',
      labels: [],
      properties: {},
      comments: [],
    });
    await assert.rejects(
      () =>
        service.bindJiraIssue({
          campaignId: 'q1-global-launch',
          issueKey: c.key,
          createNewLaunch: {
            launchCode: c.launchCode ?? c.key,
            name: c.key,
            regionLabel: 'US',
            territories: ['US'],
            channels: ['WEB'],
            windowStartIso: c.start,
            windowEndIso: c.end,
            mediaBudgetUsd: c.budget,
            deliverableIds: ['VID-HERO-60S'],
            dependsOnLaunchIds: c.deps ?? [],
          },
          expectedStamp: head.stamp,
          commandId: `invalid-bind-${c.key}`,
        }),
      expectValidation,
      `Expected VALIDATION_ERROR for ${c.key}`,
    );
  }
});

// ---------------------------------------------------------------------------
// RW-P1-3, RW-P1-4, RW-P1-5, RW-P2-4: Multi-campaign oracle, draft return redaction, swap targetLaunchIds oracle, enum-safe redaction
// ---------------------------------------------------------------------------

test('[RW-P1-3, RW-P1-4, RW-P1-5, RW-P2-4] Zero 403 oracles on bootstrap/swap targets, full draft return redaction, and enum-safe launchCode redaction', async () => {
  const { transport, service } = createStack();
  transport.addProject({
    id: '10002',
    key: 'SEC',
    name: 'Secret Launch',
    style: 'classic',
    projectTypeKey: 'business',
    issueTypes: [{ id: '10200', name: 'Task', supportsDueDate: true }],
    workflowName: 'SEC-WF',
    workflowEditable: true,
  });

  const seed1 = await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });
  const seed2 = await service.seedPresetCampaign({ presetId: 'holiday-broadcast', projectKey: 'SEC' });

  // Bind a restricted launch with short enum launchCode "EU" and accessible "EUROPE"
  transport.addIssue({
    id: '20001',
    key: 'MKT-1',
    projectKey: 'MKT',
    summary: 'Secret EU Blitz',
    statusName: 'In Review',
    statusCategoryKey: 'indeterminate',
    dueDate: '2026-01-10',
    labels: [],
    properties: {},
    comments: [],
  });
  transport.addIssue({
    id: '20099',
    key: 'MKT-109',
    projectKey: 'MKT',
    summary: 'Public EUROPE Summit',
    statusName: 'In Review',
    statusCategoryKey: 'indeterminate',
    dueDate: '2026-01-10',
    labels: [],
    properties: {},
    comments: [],
  });

  const b1 = await service.bindJiraIssue({
    campaignId: 'q1-global-launch',
    issueKey: 'MKT-1',
    createNewLaunch: {
      launchCode: 'EU',
      name: 'Secret EU Launch',
      regionLabel: 'EU',
      territories: ['EU'],
      channels: ['PAID_SOCIAL'],
      windowStartIso: '2026-01-05',
      windowEndIso: '2026-01-15',
      mediaBudgetUsd: 333000,
      deliverableIds: ['VID-EMEA-CUTDOWN'],
    },
    expectedStamp: seed1.campaign.snapshot.stamp,
    commandId: 'bind-eu-short',
  });
  await service.bindJiraIssue({
    campaignId: 'q1-global-launch',
    issueKey: 'MKT-109',
    createNewLaunch: {
      launchCode: 'EUROPE',
      name: 'Public EUROPE Campaign',
      regionLabel: 'EU',
      territories: ['EU'],
      channels: ['WEB'],
      windowStartIso: '2026-01-05',
      windowEndIso: '2026-01-10',
      mediaBudgetUsd: 250000,
      deliverableIds: ['VID-HERO-60S'],
    },
    expectedStamp: b1.snapshot.stamp,
    commandId: 'bind-europe-public',
  });

  const mkt104Key = seed1.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!.jiraIssueKey!;
  const secKey = seed2.campaign.snapshot.launches[0].jiraIssueKey!;
  transport.forbiddenIssueKeys.add('MKT-1');
  transport.forbiddenIssueKeys.add(mkt104Key);
  transport.forbiddenIssueKeys.add(secKey);

  // RW-P1-3: getBootstrap({ issueKey }) must NOT switch activeCampaign for 403-restricted ticket
  const bootRestricted = await service.getBootstrap({ issueKey: secKey });
  const bootFake = await service.getBootstrap({ issueKey: 'ZZZ-999' });
  assert.equal(bootRestricted.activeCampaign?.snapshot.campaignId, 'q1-global-launch');
  assert.equal(
    bootRestricted.activeCampaign?.snapshot.campaignId,
    bootFake.activeCampaign?.snapshot.campaignId,
  );
  assert.equal(bootRestricted.boundLaunchForIssue, undefined);

  // RW-P1-5: computeMinCostSwap targetLaunchIds oracle
  const swapRestricted = await service.computeMinCostSwap({
    campaignId: 'q1-global-launch',
    targetLaunchIds: [mkt104Key],
  });
  const swapFake = await service.computeMinCostSwap({
    campaignId: 'q1-global-launch',
    targetLaunchIds: ['NONEXIST-999'],
  });
  assert.deepEqual(swapRestricted, swapFake);
  assert.deepEqual(swapRestricted.targetLaunchIds, []);

  // RW-P2-4: Restricted launchCode "EU" must NOT corrupt territory token "EU" or "EUROPE"
  const view = await service.getCampaignState({ campaignId: 'q1-global-launch' });
  const summaryJson = JSON.stringify(view.clearanceSummary);
  assert.equal(summaryJson.includes('in [Restricted Launch]/'), false);
  assert.equal(summaryJson.includes('[Restricted Launch] Paid Social'), false);
  assert.ok(view.clearanceSummary.launchEvaluations['EUROPE']);

  // RW-P1-4: stageRemediationDraft return payload fully redacts targetLaunchIds & carveOuts
  const staged = await service.stageRemediationDraft({
    campaignId: 'q1-global-launch',
    remediationType: 'TERRITORY_CARVE_OUT',
    rationale: 'Stage carve-out',
  });
  assert.equal(staged.targetLaunchIds.includes('EU'), false);
  assert.equal(staged.targetLaunchIds.includes(mkt104Key), false);
  assert.equal(staged.carveOuts.some((c) => c.launchCode === 'EU'), false);
  assert.ok(staged.carveOuts.some((c) => c.launchCode === REDACTION_LABEL));
});

// ---------------------------------------------------------------------------
// RW-P1-7: Bounded slipDays in riderAudit.ts
// ---------------------------------------------------------------------------

test('[RW-P1-7] auditRightsRider bounds slipDays to [-3650, 3650] fail-closed without RangeError', () => {
  const { snapshot } = createPresetCampaign('q1-global-launch');
  const res = runAuditRightsRider(snapshot, {
    riderSourceText: 'Extreme slip rider',
    amendments: [
      {
        id: 'extreme-1',
        kind: 'SLIP_LAUNCH_DATE',
        clauseText: 'Slip by 1 billion days',
        launchId: 'MKT-104',
        slipDays: 1_000_000_000,
      },
      {
        id: 'extreme-2',
        kind: 'SLIP_LAUNCH_DATE',
        clauseText: 'Slip by -4000 days',
        launchId: 'MKT-104',
        slipDays: -4000,
      },
    ],
  });
  assert.equal(res.validClauseCount, 0);
  assert.equal(res.unparsedOrInvalidClauseCount, 2);
  assert.ok(res.clauseFindings.every((f) => !f.applied && f.validationError?.includes('3650')));
});

// ---------------------------------------------------------------------------
// RW-P1-8, RW-P1-9, RW-P2-5, RW-P2-6: Fuzzy campaignId, blast-radius fail-closed, forensics word-boundary & chainValid: false
// ---------------------------------------------------------------------------

test('[RW-P1-8, RW-P1-9, RW-P2-5, RW-P2-6] Fuzzy campaignId, blast-radius invalid enum fail-closed, and forensics boundary/chainValid', async () => {
  const { transport, service, actions } = createStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });

  // RW-P1-8: Fuzzy prefix, projectKey, and friendly name resolution + fail closed on unknown
  assert.equal(await service.resolveDefaultCampaignId('q1-global'), 'q1-global-launch');
  assert.equal(await service.resolveDefaultCampaignId('MKT'), 'q1-global-launch');
  assert.equal(await service.resolveDefaultCampaignId('Q1 Global Launch'), 'q1-global-launch');
  assert.equal(await service.resolveDefaultCampaignId('Q1 Global Product Launch'), 'q1-global-launch');
  assert.equal(await service.resolveDefaultCampaignId('unknown-campaign-xyz'), undefined);

  // RW-P1-9: Invalid revokedTerritory / revokedChannel fails closed (0 newly blocked, not full asset revocation)
  const badTerr = await actions.inspectAssetBlastRadiusAction({
    campaignId: 'q1-global-launch',
    assetId: 'AUD-12',
    revokedTerritory: 'MARS_INVALID',
  });
  assert.equal(badTerr.newlyBlockedIfRevokedCount, 0);
  assert.ok(String(badTerr.summary).includes('Fail-closed'));

  const badChan = await actions.inspectAssetBlastRadiusAction({
    campaignId: 'q1-global-launch',
    assetId: 'AUD-12',
    revokedChannel: 'HOLOGRAM',
  });
  assert.equal(badChan.newlyBlockedIfRevokedCount, 0);
  assert.ok(String(badChan.summary).includes('Fail-closed'));

  // RW-P2-6: Missing/denied campaign returns chainValid: false
  const deniedForensics = await actions.inspectAuditForensicsAction({
    campaignId: 'does-not-exist',
  });
  assert.equal(deniedForensics.chainValid, false);

  // RW-P2-5: Word-boundary issueKeyFilter prevents MKT-1 matching MKT-101..106
  transport.addIssue({
    id: '20001',
    key: 'MKT-1',
    projectKey: 'MKT',
    summary: 'Short Launch',
    statusName: 'In Review',
    statusCategoryKey: 'indeterminate',
    dueDate: '2026-01-10',
    labels: [],
    properties: {},
    comments: [],
  });
  const bound = await service.bindJiraIssue({
    campaignId: 'q1-global-launch',
    issueKey: 'MKT-1',
    createNewLaunch: {
      launchCode: 'L-SHORT',
      name: 'Short Launch',
      regionLabel: 'US',
      territories: ['US'],
      channels: ['WEB'],
      windowStartIso: '2026-01-05',
      windowEndIso: '2026-01-10',
      mediaBudgetUsd: 10000,
      deliverableIds: ['VID-HERO-60S'],
    },
    expectedStamp: seeded.campaign.snapshot.stamp,
    commandId: 'bind-short-mkt1',
  });
  await service.updateLaunchDates({
    campaignId: 'q1-global-launch',
    launchId: 'MKT-101',
    windowStartIso: '2026-01-05',
    windowEndIso: '2026-01-11',
    cascadeDependents: false,
    expectedStamp: bound.snapshot.stamp,
    commandId: 'upd-mkt-101',
  });
  const forensicsMkt1 = await actions.inspectAuditForensicsAction({
    campaignId: 'q1-global-launch',
    issueKey: 'MKT-1',
    maxEvents: 25,
  });
  assert.equal(forensicsMkt1.chainValid, true);
  assert.ok(String(forensicsMkt1.recentEventSummary).includes('MKT-1'));
  assert.equal(String(forensicsMkt1.recentEventSummary).includes('MKT-101'), false);
});

// ---------------------------------------------------------------------------
// RW-P2-2 & RW-P2-3: DISMISS idempotency & no orphan draft on CAS conflict
// ---------------------------------------------------------------------------

test('[RW-P2-2 & RW-P2-3] applyStagedDraft(DISMISS) is idempotent and stageRemediationDraft leaves zero orphans on STALE_SNAPSHOT', async () => {
  const { driver, store, service } = createStack();
  const campaignId = 'q1-global-launch';
  await service.seedPresetCampaign({ presetId: campaignId, projectKey: 'MKT' });

  // RW-P2-3: Inject CAS conflict during transact() -> zero orphaned drafts!
  const origTransact = driver.transact.bind(driver);
  driver.transact = async () => {
    const err = new Error('Simulated CAS conflict') as Error & {
      code: string;
      responseDetails: { status: number };
    };
    err.code = 'TRANSACTION_CONFLICT';
    err.responseDetails = { status: 409 };
    throw err;
  };
  await assert.rejects(
    () =>
      service.stageRemediationDraft({
        campaignId,
        remediationType: 'ASSET_SWAP',
        rationale: 'Should not orphan',
        swaps: [
          {
            fromAssetId: 'AUD-12',
            fromAssetCode: 'AUD-12',
            fromAssetName: 'Pulse',
            toAssetId: 'AUD-19',
            toAssetCode: 'AUD-19',
            toAssetName: 'Horizon',
            swapCostUsd: 1200,
            affectedDeliverableIds: ['VID-EMEA-CUTDOWN'],
            restoredLaunchIds: [],
          },
        ],
      }),
    (err: unknown) => (err as { code?: string })?.code === 'STALE_SNAPSHOT',
  );
  driver.transact = origTransact;
  assert.equal((await store.listStagedDrafts(campaignId)).length, 0);

  // RW-P2-2: Stage cleanly, dismiss once, replay exact DISMISS commandId cleanly, reject conflicting payload
  const draft = await service.stageRemediationDraft({
    campaignId,
    remediationType: 'ASSET_SWAP',
    rationale: 'Dismiss idempotency check',
    swaps: [
      {
        fromAssetId: 'AUD-12',
        fromAssetCode: 'AUD-12',
        fromAssetName: 'Pulse',
        toAssetId: 'AUD-19',
        toAssetCode: 'AUD-19',
        toAssetName: 'Horizon',
        swapCostUsd: 1200,
        affectedDeliverableIds: ['VID-EMEA-CUTDOWN'],
        restoredLaunchIds: [],
      },
    ],
  });
  const head = await service.getCampaignHeadStatus({ campaignId });
  await service.applyStagedDraft({
    campaignId,
    draftId: draft.draftId,
    action: 'DISMISS',
    expectedStamp: head.stamp,
    commandId: 'dismiss-idem-1',
  });
  // Idempotent replay with original stamp must succeed cleanly without duplicate event
  const replayed = await service.applyStagedDraft({
    campaignId,
    draftId: draft.draftId,
    action: 'DISMISS',
    expectedStamp: head.stamp,
    commandId: 'dismiss-idem-1',
  });
  assert.equal(replayed.stagedDrafts[0].status, 'DISMISSED');
  const verification = await service.verifyAuditChain({ campaignId });
  assert.equal(verification.valid, true);
  assert.equal(verification.checkedEventCount, 6); // 4 genesis + 1 staged + 1 dismissed

  // Conflicting payload on same commandId must fail with VALIDATION_ERROR
  await assert.rejects(
    () =>
      service.applyStagedDraft({
        campaignId,
        draftId: draft.draftId,
        action: 'APPLY',
        expectedStamp: replayed.snapshot.stamp,
        commandId: 'dismiss-idem-1',
      }),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_ERROR',
  );
});

// ---------------------------------------------------------------------------
// RW-P2-7: issueContextStatus rethrows NeedsAuthenticationError
// ---------------------------------------------------------------------------

test('[RW-P2-7] issueContextStatusHandler rethrows NeedsAuthenticationError instead of swallowing consent prompt', async () => {
  const { transport, jira } = createStack();
  transport.needsAuth = true;
  const handler = createIssueContextStatusHandler(jira);

  await assert.rejects(
    () => handler({ issueKey: 'MKT-104' }),
    (err: unknown) => err instanceof NeedsAuthenticationError,
  );
});
