import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { NeedsAuthenticationError } from '@forge/api';
import { createRightsActions } from '../../src/actions/rightsActions';
import { createIssueUpdatedTriggerHandler } from '../../src/handlers/issueTrigger';
import { createForgeResolver, invokeResolverMethod } from '../../src/handlers/resolver';
import { MCP_TOOL_KEYS, type McpToolKey } from '../../src/handlers/resolverContract';
import { CLEARANCE_PROPERTY_KEY, JiraAdapter } from '../../src/services/jiraAdapter';
import { REDACTION_LABEL } from '../../src/services/redactionService';
import { RightsCommandService } from '../../src/services/rightsCommandService';
import { RightsStore } from '../../src/storage/rightsStore';
import { InMemoryKvsDriver } from './helpers/inMemoryKvsDriver';
import { MockJiraTransport } from './helpers/mockJiraTransport';

function createSecurityStack() {
  const driver = new InMemoryKvsDriver();
  const transport = new MockJiraTransport();
  const store = new RightsStore(driver);
  const jira = new JiraAdapter(transport);
  const service = new RightsCommandService(store, jira);
  const actions = createRightsActions(service);
  service.setMcpExecutor(actions.executeToolByKey);
  const resolver = createForgeResolver(service);
  const trigger = createIssueUpdatedTriggerHandler({ store });
  return { driver, transport, store, jira, service, actions, resolver, trigger };
}

/** Parses declared non-null output schemas for all 8 actions straight from app/manifest.yml. */
function parseManifestActionOutputSchemas(): Record<string, Record<string, 'string' | 'number' | 'boolean'>> {
  const manifestPath = path.resolve(process.cwd(), 'manifest.yml');
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const actionSection = raw.split(/\n  action:\n/)[1]?.split(/\n  function:\n/)[0] ?? '';
  const blocks = actionSection.split(/(?:^|\n)    - key:\s*/).filter((b) => b.trim().length > 0);
  const schemas: Record<string, Record<string, 'string' | 'number' | 'boolean'>> = {};

  for (const block of blocks) {
    const key = block.split('\n')[0].trim();
    const outputsBlock = block.split(/\n      outputs:\n/)[1]?.split(/\n      outputContext:\n/)[0] ?? '';
    const fields: Record<string, 'string' | 'number' | 'boolean'> = {};
    const fieldRegex = /^        ([a-zA-Z0-9_]+):\n          type:\s*(string|number|boolean)/gm;
    let m: RegExpExecArray | null;
    while ((m = fieldRegex.exec(outputsBlock)) !== null) {
      fields[m[1]] = m[2] as 'string' | 'number' | 'boolean';
    }
    schemas[key] = fields;
  }
  return schemas;
}

function assertStrictManifestOutput(
  toolKey: McpToolKey,
  output: Record<string, unknown>,
  schemas: Record<string, Record<string, 'string' | 'number' | 'boolean'>>,
) {
  const schema = schemas[toolKey];
  assert.ok(schema && Object.keys(schema).length > 0, `Schema must exist for ${toolKey}`);
  for (const [field, expectedType] of Object.entries(schema)) {
    const val = output[field];
    assert.notEqual(val, null, `${toolKey}.${field} must never be null`);
    assert.notEqual(val, undefined, `${toolKey}.${field} must never be undefined`);
    assert.equal(
      typeof val,
      expectedType,
      `${toolKey}.${field} expected ${expectedType}, got ${typeof val} (${JSON.stringify(val)})`,
    );
    if (expectedType === 'number') {
      assert.equal(Number.isFinite(val), true, `${toolKey}.${field} must be finite number`);
    }
  }
}

// ---------------------------------------------------------------------------
// 1. All 8 Shared Actions: Strict Non-Null Manifest Outputs (Happy + Empty)
// ---------------------------------------------------------------------------

test('All 8 shared MCP/Rovo/Automation actions satisfy strict non-null app/manifest.yml output schemas on empty site', async () => {
  const { actions } = createSecurityStack();
  const schemas = parseManifestActionOutputSchemas();

  const emptyInputs: Record<McpToolKey, Record<string, unknown>> = {
    'list-campaigns': {},
    'evaluate-launch-clearance': { issueKeyOrLaunchId: 'MKT-104' },
    'simulate-date-slip': { issueKeyOrLaunchId: 'MKT-104', slipDays: 6 },
    'compute-min-cost-swap': {},
    'audit-rights-rider': { riderSummary: 'Test', amendmentsJson: '[]' },
    'inspect-asset-blast-radius': { assetId: 'AUD-12' },
    'inspect-audit-forensics': {},
    'stage-clearance-remediation': {
      remediationType: 'ASSET_SWAP',
      rationale: 'Test',
      confirmStage: false,
    },
  };

  for (const toolKey of MCP_TOOL_KEYS) {
    const out = await actions.executeToolByKey(toolKey, emptyInputs[toolKey]);
    assertStrictManifestOutput(toolKey, out, schemas);
  }
});

test('All 8 shared MCP/Rovo/Automation actions produce exact deterministic results & strict non-null outputs on seeded q1-global-launch', async () => {
  const { service, actions } = createSecurityStack();
  const schemas = parseManifestActionOutputSchemas();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });
  const mkt104Key = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!.jiraIssueKey!;

  // 1. list-campaigns
  const listOut = await actions.listCampaignsAction({});
  assertStrictManifestOutput('list-campaigns', listOut, schemas);
  assert.equal(listOut.campaignCount, 1);
  assert.equal(listOut.activeCampaignId, 'q1-global-launch');
  assert.equal(listOut.totalMediaAtRiskUsd, 1_500_000);

  // 2. evaluate-launch-clearance
  const evalOut = await actions.evaluateLaunchClearanceAction({ issueKeyOrLaunchId: 'MKT-102' });
  assertStrictManifestOutput('evaluate-launch-clearance', evalOut, schemas);
  assert.equal(evalOut.isCleared, false);
  assert.equal(evalOut.mediaAtRiskUsd, 1_500_000);
  assert.ok(String(evalOut.certificateHash).length === 64);

  // 3. simulate-date-slip (+6d on MKT-104)
  const slipOut = await actions.simulateDateSlipAction({
    issueKeyOrLaunchId: mkt104Key,
    slipDays: 6,
    cascadeDependents: true,
  });
  assertStrictManifestOutput('simulate-date-slip', slipOut, schemas);
  assert.equal(slipOut.newlyBlockedCount, 4);
  assert.equal(slipOut.newlyExposedMediaUsd, 1_400_000);
  assert.ok(String(slipOut.tripwireAssetIds).includes('AUD-12'));

  // 4. compute-min-cost-swap (with counterfactual +6d overlay)
  const swapOut = await actions.computeMinCostSwapAction({
    slipLaunchKeyOrId: mkt104Key,
    slipDays: 6,
  });
  assertStrictManifestOutput('compute-min-cost-swap', swapOut, schemas);
  assert.equal(swapOut.optimalityProven, true);
  assert.equal(swapOut.totalSwapCostUsd, 1_200);
  assert.ok(String(swapOut.swapActionsSummary).includes('AUD-12 -> AUD-19'));

  // 5. audit-rights-rider (valid JSON + malformed JSON fail-closed check)
  const riderOut = await actions.auditRightsRiderAction({
    launchKeyOrId: mkt104Key,
    riderSummary: 'Shorten AUD-12 EU/DACH Paid Social end date to 2026-01-08',
    amendmentsJson: JSON.stringify([
      {
        id: 'cl-1',
        kind: 'RESTRICT_WINDOW',
        clauseText: 'AUD-12 ends Jan 8 in EU/DACH Paid Social',
        assetId: 'AUD-12',
        territories: ['EU', 'DACH'],
        channels: ['PAID_SOCIAL'],
        newValidUntilIso: '2026-01-08',
      },
    ]),
  });
  assertStrictManifestOutput('audit-rights-rider', riderOut, schemas);
  assert.equal(riderOut.validClauseCount, 1);
  assert.ok(Number(riderOut.deltaMediaAtRiskUsd) > 0);

  const badJsonRider = await actions.auditRightsRiderAction({
    riderSummary: 'Broken JSON',
    amendmentsJson: '{not valid json',
  });
  assertStrictManifestOutput('audit-rights-rider', badJsonRider, schemas);
  assert.equal(badJsonRider.unparsedOrInvalidClauseCount, 1);

  // 6. inspect-asset-blast-radius
  const blastOut = await actions.inspectAssetBlastRadiusAction({
    assetId: 'AUD-12',
    revokedTerritory: 'EU',
    revokedChannel: 'PAID_SOCIAL',
  });
  assertStrictManifestOutput('inspect-asset-blast-radius', blastOut, schemas);
  assert.equal(blastOut.assetId, 'AUD-12');
  assert.ok(Number(blastOut.newlyBlockedIfRevokedCount) >= 3);

  // 7. inspect-audit-forensics
  const forensicsOut = await actions.inspectAuditForensicsAction({ maxEvents: 10 });
  assertStrictManifestOutput('inspect-audit-forensics', forensicsOut, schemas);
  assert.equal(forensicsOut.chainValid, true);
  assert.equal(forensicsOut.checkedEventCount, 4);

  // 8. stage-clearance-remediation (confirmStage: true stages server-verified draft)
  const stageOut = await actions.stageClearanceRemediationAction({
    remediationType: 'ASSET_SWAP',
    rationale: 'Pre-clear EMEA against +6d slip using AUD-19',
    confirmStage: true,
    fromAssetId: 'AUD-12',
    toAssetId: 'AUD-19',
    issueKey: mkt104Key,
  });
  assertStrictManifestOutput('stage-clearance-remediation', stageOut, schemas);
  assert.equal(stageOut.staged, true);
  assert.equal(stageOut.executable, true);
  assert.equal(stageOut.verificationMode, 'SWAP_OPTIMAL_VERIFIED');
  assert.equal(stageOut.totalSwapCostUsd, 1_200);
});

// ---------------------------------------------------------------------------
// 2. confirmStage: false Zero-Write Guard & Server Re-Verification Refusal
// ---------------------------------------------------------------------------

test('stage-clearance-remediation enforces confirmStage: true with ZERO KVS writes on refusal and refuses unsigned swaps', async () => {
  const { driver, service, actions } = createSecurityStack();
  await service.seedPresetCampaign({ presetId: 'q1-global-launch', projectKey: 'MKT' });

  driver.resetMetrics();
  for (const badConfirm of [false, undefined, 'true', 1, null]) {
    const out = await actions.stageClearanceRemediationAction({
      remediationType: 'ASSET_SWAP',
      rationale: 'Attempt unconfirmed stage',
      confirmStage: badConfirm,
      fromAssetId: 'AUD-12',
      toAssetId: 'AUD-19',
    });
    assert.equal(out.staged, false);
    assert.equal(out.status, 'REJECTED');
    assert.equal(out.verificationMode, 'REFUSED');
  }
  assert.equal(driver.setWriteCount, 0, 'Refused confirmStage MUST perform ZERO KVS writes');

  // Server re-verification MUST refuse swapping into UNSIGNED VO-04 even with confirmStage: true
  driver.resetMetrics();
  const unsignedRefusal = await actions.stageClearanceRemediationAction({
    remediationType: 'ASSET_SWAP',
    rationale: 'Try unsigned backup',
    confirmStage: true,
    fromAssetId: 'VO-01',
    toAssetId: 'VO-04',
  });
  assert.equal(unsignedRefusal.staged, false);
  assert.equal(unsignedRefusal.verificationMode, 'REFUSED');
  assert.equal(driver.setWriteCount, 0, 'Refused unsigned swap MUST perform ZERO KVS writes');
});

// ---------------------------------------------------------------------------
// 3. NEEDS_AUTHENTICATION_ERR Rethrow Across ALL 8 Actions + Resolver Mapping
// ---------------------------------------------------------------------------

test('All 8 shared actions rethrow NeedsAuthenticationError cleanly (never swallowed) and resolver maps it to NEEDS_AUTHENTICATION', async () => {
  const { transport, actions, resolver } = createSecurityStack();
  transport.needsAuth = true;

  const payloads: Record<McpToolKey, Record<string, unknown>> = {
    'list-campaigns': {},
    'evaluate-launch-clearance': { issueKeyOrLaunchId: 'MKT-104' },
    'simulate-date-slip': { issueKeyOrLaunchId: 'MKT-104', slipDays: 6 },
    'compute-min-cost-swap': {},
    'audit-rights-rider': { riderSummary: 'Rider', amendmentsJson: '[]' },
    'inspect-asset-blast-radius': { assetId: 'AUD-12' },
    'inspect-audit-forensics': {},
    'stage-clearance-remediation': {
      remediationType: 'ASSET_SWAP',
      rationale: 'Test',
      confirmStage: false,
    },
  };

  for (const toolKey of MCP_TOOL_KEYS) {
    await assert.rejects(
      () => actions.executeToolByKey(toolKey, payloads[toolKey]),
      NeedsAuthenticationError,
      `Action ${toolKey} MUST rethrow NeedsAuthenticationError`,
    );
  }

  const res = await invokeResolverMethod(resolver.dispatch, 'primeUserConsent', {});
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.code, 'NEEDS_AUTHENTICATION');
  }
});

// ---------------------------------------------------------------------------
// 4. Zero Restricted-Ticket Existence & Count Oracles Across ALL Actions!
// ---------------------------------------------------------------------------

test('Zero existence & count oracles across actions: 403 forbidden issue produces identical opaque output to nonexistent issue', async () => {
  const { transport, service, actions, trigger } = createSecurityStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });
  const secretKey = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!.jiraIssueKey!;
  const secretIssueId = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!.jiraIssueId!;
  const fakeKey = 'NONEXIST-999';

  // Record a real drift alarm on MKT-104 BEFORE restricting it, to test count-oracle immunity!
  await trigger({
    issue: { key: secretKey, fields: { duedate: '2026-01-16' } },
    changelog: { items: [{ field: 'duedate', fromString: '2026-01-10', toString: '2026-01-16' }] },
  });

  // Restrict MKT-104 (403 FORBIDDEN) for current caller
  transport.forbiddenIssueKeys.add(secretKey);

  // 1. evaluate-launch-clearance: forbidden === nonexistent
  assert.deepEqual(
    await actions.evaluateLaunchClearanceAction({ issueKeyOrLaunchId: secretKey }),
    await actions.evaluateLaunchClearanceAction({ issueKeyOrLaunchId: fakeKey }),
  );

  // 2. simulate-date-slip: forbidden === nonexistent
  assert.deepEqual(
    await actions.simulateDateSlipAction({ issueKeyOrLaunchId: secretKey, slipDays: 6 }),
    await actions.simulateDateSlipAction({ issueKeyOrLaunchId: fakeKey, slipDays: 6 }),
  );

  // 3. compute-min-cost-swap with slipLaunchKeyOrId: forbidden === nonexistent
  assert.deepEqual(
    await actions.computeMinCostSwapAction({ slipLaunchKeyOrId: secretKey, slipDays: 6 }),
    await actions.computeMinCostSwapAction({ slipLaunchKeyOrId: fakeKey, slipDays: 6 }),
  );

  // 4. audit-rights-rider with launchKeyOrId: forbidden === nonexistent
  assert.deepEqual(
    await actions.auditRightsRiderAction({
      launchKeyOrId: secretKey,
      riderSummary: 'Probe',
      amendmentsJson: '[]',
    }),
    await actions.auditRightsRiderAction({
      launchKeyOrId: fakeKey,
      riderSummary: 'Probe',
      amendmentsJson: '[]',
    }),
  );

  // 5. inspect-audit-forensics with issueKey: ZERO count oracle (forbidden === nonexistent)
  assert.deepEqual(
    await actions.inspectAuditForensicsAction({ issueKey: secretKey }),
    await actions.inspectAuditForensicsAction({ issueKey: fakeKey }),
  );

  // 6. stage-clearance-remediation with issueKey: forbidden === nonexistent
  assert.deepEqual(
    await actions.stageClearanceRemediationAction({
      remediationType: 'ASSET_SWAP',
      rationale: 'Probe',
      confirmStage: true,
      issueKey: secretKey,
    }),
    await actions.stageClearanceRemediationAction({
      remediationType: 'ASSET_SWAP',
      rationale: 'Probe',
      confirmStage: true,
      issueKey: fakeKey,
    }),
  );

  // 7. Campaign-wide inspect-asset-blast-radius & inspect-audit-forensics scrub secretKey while preserving counts & $ exposure
  const blast = await actions.inspectAssetBlastRadiusAction({ assetId: 'AUD-12' });
  assert.equal(String(blast.impactedLaunchKeys).includes(secretKey), false);
  assert.ok(String(blast.impactedLaunchKeys).includes(REDACTION_LABEL));
  assert.ok(Number(blast.totalMediaExposureUsd) >= 1_400_000);

  const forensicsAll = await actions.inspectAuditForensicsAction({});
  assert.equal(forensicsAll.activeDriftAlarmCount, 1);
  assert.equal(forensicsAll.driftIssueKeys, REDACTION_LABEL);
  assert.equal(JSON.stringify(forensicsAll).includes(secretKey), false);

  // 8. getBootstrap({ issueKey: secretKey }) reveals NO boundLaunchForIssue and leaks ZERO secret tokens
  const boot = await service.getBootstrap({ issueKey: secretKey });
  assert.equal(boot.boundLaunchForIssue, undefined);
  const bootJson = JSON.stringify(boot);
  assert.equal(bootJson.includes(secretKey), false, 'Bootstrap must scrub forbidden issue key');
  assert.equal(bootJson.includes(secretIssueId), false, 'Bootstrap must strip forbidden jiraIssueId');
  assert.equal(bootJson.includes('German broadcast compliance subtitle QA'), false, 'Bootstrap must scrub seeded agency rider on restricted launch');
  assert.equal(bootJson.includes('#R-2026-014'), false, 'Bootstrap must scrub rider reference on restricted launch');
});

// ---------------------------------------------------------------------------
// 5. Live 403 Redaction on Historical Time-Travel Replay & Clearance Packet Exports
// ---------------------------------------------------------------------------

test('getReplayFrame and exportClearancePacket apply LIVE 403 redaction across historical frames while preserving exact $ exposure and witness paths', async () => {
  const { transport, service } = createSecurityStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });
  const mkt104 = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!;
  const secretKey = mkt104.jiraIssueKey!;
  const secretId = mkt104.jiraIssueId!;

  // Commit +6d slip BEFORE restricting MKT-104 so frame #5 records a real violation witness path
  await service.updateLaunchDates({
    campaignId: 'q1-global-launch',
    launchId: 'MKT-104',
    windowStartIso: '2026-01-11',
    windowEndIso: '2026-01-16',
    cascadeDependents: true,
    expectedStamp: seeded.campaign.snapshot.stamp,
    commandId: 'cmd-slip-before-restrict',
  });

  // Now revoke caller's permission on MKT-104 (403 FORBIDDEN)
  transport.forbiddenIssueKeys.add(secretKey);

  // Inspect historical frames #1, #4, and #5 -> ALL must be live-redacted!
  for (const seq of [1, 4, 5]) {
    const frame = await service.getReplayFrame({ campaignId: 'q1-global-launch', sequence: seq });
    const serialized = JSON.stringify(frame);
    assert.equal(serialized.includes(secretKey), false, `Replay frame #${seq} leaked ${secretKey}`);
    assert.equal(serialized.includes(secretId), false, `Replay frame #${seq} leaked jiraIssueId ${secretId}`);
    if (seq === 5) {
      assert.equal(frame.clearanceSummary.mediaAtRiskUsd, 2_900_000, 'Exact $ exposure preserved');
      const restrictedEval = Object.values(frame.clearanceSummary.launchEvaluations).find(
        (e) => e.launchCode === REDACTION_LABEL,
      );
      assert.ok(restrictedEval, 'Restricted launch evaluation must still be present under opaque alias');
      const v = restrictedEval.violations[0];
      assert.equal(
        v.witness.formattedPath,
        `${REDACTION_LABEL} → VID-EMEA-CUTDOWN → AUD-12`,
      );
    }
  }

  // Exported JSON and CSV clearance packets MUST also live-redact MKT-104
  const jsonExport = await service.exportClearancePacket({
    campaignId: 'q1-global-launch',
    format: 'json',
  });
  assert.equal(jsonExport.content.includes(secretKey), false);
  assert.equal(jsonExport.content.includes(secretId), false);
  assert.ok(jsonExport.content.includes(REDACTION_LABEL));

  const csvExport = await service.exportClearancePacket({
    campaignId: 'q1-global-launch',
    format: 'csv',
  });
  assert.equal(csvExport.content.includes(secretKey), false);
  assert.ok(csvExport.content.includes(REDACTION_LABEL));
});

// ---------------------------------------------------------------------------
// 6. Coordinator RBAC Enforcement Across All Mutating Operations
// ---------------------------------------------------------------------------

test('Coordinator RBAC blocks non-coordinator users with FORBIDDEN across all 7 mutating operations', async () => {
  const { transport, service } = createSecurityStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });

  // Coordinator stages a draft first
  const draft = await service.stageRemediationDraft({
    campaignId: 'q1-global-launch',
    remediationType: 'ASSET_SWAP',
    rationale: 'Swap AUD-12 to AUD-19',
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
  const head = await service.getCampaignHeadStatus({ campaignId: 'q1-global-launch' });

  // Switch active Jira user to a non-coordinator stakeholder
  transport.currentUser = {
    accountId: 'acc-read-only-stakeholder',
    displayName: 'Alex Viewer',
    avatarUrls: { '48x48': 'https://example.invalid/viewer.png' },
  };

  const expectForbidden = (err: unknown) => (err as { code?: string })?.code === 'FORBIDDEN';

  await assert.rejects(
    () =>
      service.applyAssetSwap({
        campaignId: 'q1-global-launch',
        swaps: [{ fromAssetId: 'AUD-12', toAssetId: 'AUD-19' }],
        expectedStamp: head.stamp,
        commandId: 'cmd-rbac-1',
      }),
    expectForbidden,
  );

  await assert.rejects(
    () =>
      service.recordReleaseVerification({
        campaignId: 'q1-global-launch',
        assetId: 'VO-04',
        releaseReference: 'REF-1',
        signerName: 'Someone',
        signedAtIso: '2026-01-06T00:00:00.000Z',
        expectedStamp: head.stamp,
        commandId: 'cmd-rbac-2',
      }),
    expectForbidden,
  );

  await assert.rejects(
    () =>
      service.updateLaunchDates({
        campaignId: 'q1-global-launch',
        launchId: 'MKT-104',
        windowStartIso: '2026-01-06',
        windowEndIso: '2026-01-12',
        expectedStamp: head.stamp,
        commandId: 'cmd-rbac-3',
      }),
    expectForbidden,
  );

  await assert.rejects(
    () =>
      service.applyStagedDraft({
        campaignId: 'q1-global-launch',
        draftId: draft.draftId,
        action: 'APPLY',
        expectedStamp: head.stamp,
        commandId: 'cmd-rbac-4',
      }),
    expectForbidden,
  );

  await assert.rejects(
    () =>
      service.bindJiraIssue({
        campaignId: 'q1-global-launch',
        issueKey: 'MKT-104',
        launchId: 'MKT-104',
        expectedStamp: head.stamp,
        commandId: 'cmd-rbac-5',
      }),
    expectForbidden,
  );

  await assert.rejects(
    () =>
      service.unbindJiraIssue({
        campaignId: 'q1-global-launch',
        launchId: 'MKT-104',
        expectedStamp: head.stamp,
        commandId: 'cmd-rbac-6',
      }),
    expectForbidden,
  );

  await assert.rejects(
    () => service.resetDemoSite({ campaignId: 'q1-global-launch' }),
    expectForbidden,
  );

  // Confirm campaign revision remained completely untouched
  const headAfter = await service.getCampaignHeadStatus({ campaignId: 'q1-global-launch' });
  assert.equal(headAfter.revision, seeded.campaign.snapshot.revision);
});

// ---------------------------------------------------------------------------
// 7. Human-Commented Preservation in Full Reset + Production Bundle Purity
// ---------------------------------------------------------------------------

test('resetDemoSite preserves human-commented example issue while deleting receipt-only issues and GCing 100% of KVS', async () => {
  const { driver, transport, service } = createSecurityStack();
  const seeded = await service.seedPresetCampaign({
    presetId: 'q1-global-launch',
    projectKey: 'MKT',
  });

  const mkt104Key = seeded.campaign.snapshot.launches.find((l) => l.id === 'MKT-104')!.jiraIssueKey!;
  // Add a real human comment onto MKT-104 (alongside RightsWindow's receipt comment)
  transport.issues.get(mkt104Key)!.comments.push({
    id: 'human-42',
    body: {
      version: 1,
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Legal team note: hold for DACH review' }] }],
    },
    properties: [],
  });

  const reset = await service.resetDemoSite({ campaignId: 'q1-global-launch' });
  assert.equal(reset.deletedIssueKeys.length, 5);
  assert.deepEqual(reset.unboundIssueKeys, [mkt104Key]);
  assert.equal(transport.issues.has(mkt104Key), true, 'Human-commented issue must be preserved');
  assert.equal(
    CLEARANCE_PROPERTY_KEY in transport.issues.get(mkt104Key)!.properties,
    false,
    'Clearance property must be stripped from preserved issue',
  );
  assert.deepEqual(driver.listKvKeys('rw:camp:q1-global-launch:'), []);
  assert.deepEqual(driver.listEntityKeys('rw-head'), []);
});

test('Production app/src/ bundle NEVER imports test-only InMemoryKvsDriver or MockJiraTransport', () => {
  const srcRoot = path.resolve(process.cwd(), 'src');
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
    }
    return out;
  };
  for (const file of walk(srcRoot)) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      content.includes('InMemoryKvsDriver'),
      false,
      `${file} must NEVER reference InMemoryKvsDriver`,
    );
    assert.equal(
      content.includes('MockJiraTransport'),
      false,
      `${file} must NEVER reference MockJiraTransport`,
    );
  }
});
