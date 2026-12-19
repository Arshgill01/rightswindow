import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  evaluateCampaignClearance,
  evaluateLaunchClearance,
  EXPIRING_SOON_HEADROOM_DAYS,
  traverseLaunchAssetGraph,
  verifyClearanceCertificate,
} from '../../src/domain/rightswindow/clearance';
import { sha256HexSync } from '../../src/domain/rightswindow/pureHash';
import { isoDateEndOfDayMs } from '../../src/domain/rightswindow/territories';
import type {
  AtomicRightsAsset,
  CampaignSnapshot,
  CompositeDeliverable,
  ReleaseStatus,
} from '../../src/domain/rightswindow/types';

function makeBaseSnapshot(): CampaignSnapshot {
  const assets: AtomicRightsAsset[] = [
    {
      id: 'AUD-1',
      code: 'AUD-1',
      name: 'Verified Global Track',
      kind: 'AUDIO_TRACK',
      roleTag: 'AUDIO',
      licensor: 'Meridian',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-aud-1',
          territories: ['GLOBAL'],
          channels: ['WEB', 'PAID_SOCIAL', 'BROADCAST'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-01-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
  ];
  const deliverables: CompositeDeliverable[] = [
    {
      id: 'DEL-1',
      code: 'DEL-1',
      name: 'Hero Video',
      kind: 'HERO_VIDEO',
      assetIds: ['AUD-1'],
    },
  ];
  return {
    campaignId: 'camp-test',
    name: 'Test Campaign',
    description: 'Unit test campaign',
    projectKey: 'MKT',
    isExample: true,
    revision: 1,
    stamp: 'stamp-1',
    referenceDateIso: '2026-01-05',
    brandCategories: ['AI_CLOUD'],
    assets,
    deliverables,
    launches: [
      {
        id: 'L-1',
        launchCode: 'MKT-1',
        name: 'DACH Social',
        regionLabel: 'DACH',
        jiraIssueKey: 'MKT-1',
        territories: ['DACH'],
        channels: ['PAID_SOCIAL'],
        windowStartIso: '2026-01-05',
        windowEndIso: '2026-01-15',
        mediaBudgetUsd: 500_000,
        deliverableIds: ['DEL-1'],
        dependsOnLaunchIds: [],
        competitorCategories: [],
      },
    ],
    updatedAtIso: '2026-01-05T10:00:00.000Z',
    updatedByAccountId: 'acct-1',
  };
}

describe('clearance (Solver 1 — 4D Containment, Fail-Closed & Certificates)', () => {
  it('clears a valid launch and produces a browser-verifiable SHA-256 certificate & workflow gate', () => {
    const snap = makeBaseSnapshot();
    const ev = evaluateLaunchClearance(snap, 'L-1');

    assert.equal(ev.isCleared, true);
    assert.equal(ev.clearanceState, 'CLEARED');
    assert.equal(ev.earliestExpiryIso, '2026-01-31');
    assert.equal(ev.earliestExpiryMs, isoDateEndOfDayMs('2026-01-31'));
    assert.equal(ev.headroomDays, 16);
    assert.equal(ev.mediaAtRiskUsd, 0);
    assert.equal(ev.violations.length, 0);
    assert.equal(ev.workflowGate.launchAllowed, true);
    assert.equal(ev.workflowGate.certificateHash, ev.certificate.digestSha256);

    assert.equal(verifyClearanceCertificate(ev.certificate).valid, true);
    assert.equal(verifyClearanceCertificate(ev.certificate, snap).valid, true);
  });

  it('flags EXPIRING_SOON at exact <= 5d headroom while remaining launchAllowed=true', () => {
    const snap = makeBaseSnapshot();
    // Window ends Jan 26, grant ends Jan 31 -> exact 5d headroom
    snap.launches[0].windowEndIso = '2026-01-26';
    const ev5 = evaluateLaunchClearance(snap, 'L-1');
    assert.equal(ev5.headroomDays, EXPIRING_SOON_HEADROOM_DAYS);
    assert.equal(ev5.clearanceState, 'EXPIRING_SOON');
    assert.equal(ev5.isCleared, true);
    assert.equal(ev5.workflowGate.launchAllowed, true);
    assert.equal(ev5.certificate.decision, 'CLEARED');
    assert.equal(ev5.certificate.violationCount, 0);
    assert.equal(ev5.warnings.length, 1);

    // Window ends Jan 25 -> 6d headroom -> CLEARED
    snap.launches[0].windowEndIso = '2026-01-25';
    const ev6 = evaluateLaunchClearance(snap, 'L-1');
    assert.equal(ev6.headroomDays, 6);
    assert.equal(ev6.clearanceState, 'CLEARED');
    assert.equal(ev6.warnings.length, 0);
  });

  it('fails closed on every non-SIGNED_VERIFIED releaseStatus and missing asset IDs', () => {
    const nonVerified: Array<{ status: ReleaseStatus; expected: string }> = [
      { status: 'UNSIGNED', expected: 'UNKNOWN_MISSING_RELEASE' },
      { status: 'PENDING_LEGAL', expected: 'UNKNOWN_MISSING_RELEASE' },
      { status: 'EXPIRED_RELEASE', expected: 'UNKNOWN_MISSING_RELEASE' },
      { status: 'REVOKED', expected: 'LICENSE_REVOKED' },
    ];

    for (const { status, expected } of nonVerified) {
      const snap = makeBaseSnapshot();
      snap.assets[0].releaseStatus = status;
      const ev = evaluateLaunchClearance(snap, 'L-1');
      assert.equal(ev.isCleared, false);
      assert.equal(ev.clearanceState, expected);
      assert.equal(ev.workflowGate.launchAllowed, false);
      assert.equal(ev.mediaAtRiskUsd, 500_000);
      assert.deepEqual(ev.blockedAssetIds, ['AUD-1']);
    }

    // Dangling/missing asset ID in deliverable must fail closed
    const missingSnap = makeBaseSnapshot();
    missingSnap.deliverables[0].assetIds.push('MISSING-99');
    const missingEv = evaluateLaunchClearance(missingSnap, 'L-1');
    assert.equal(missingEv.isCleared, false);
    assert.equal(missingEv.clearanceState, 'UNKNOWN_MISSING_RELEASE');
    assert.ok(missingEv.blockedAssetIds.includes('MISSING-99'));
  });

  it('handles cyclic deliverable graphs and diamond DAGs safely without infinite loops', () => {
    const snap = makeBaseSnapshot();
    snap.deliverables = [
      {
        id: 'D-A',
        code: 'D-A',
        name: 'Parent',
        kind: 'HERO_VIDEO',
        assetIds: [],
        childDeliverableIds: ['D-B', 'D-C'],
      },
      {
        id: 'D-B',
        code: 'D-B',
        name: 'Child B',
        kind: 'SOCIAL_CUTDOWN',
        assetIds: ['AUD-1'],
        childDeliverableIds: ['D-A', 'D-D'], // cycle back to D-A!
      },
      {
        id: 'D-C',
        code: 'D-C',
        name: 'Child C',
        kind: 'SOCIAL_CUTDOWN',
        assetIds: [],
        childDeliverableIds: ['D-D', 'D-C'], // self-loop + diamond to D-D!
      },
      {
        id: 'D-D',
        code: 'D-D',
        name: 'Leaf D',
        kind: 'LAUNCH_DECK',
        assetIds: ['AUD-2'],
      },
    ];
    snap.assets.push({
      ...snap.assets[0],
      id: 'AUD-2',
      code: 'AUD-2',
      releaseStatus: 'UNSIGNED',
    });
    snap.launches[0].deliverableIds = ['D-A'];

    const traversal = traverseLaunchAssetGraph(
      snap.launches[0],
      new Map(snap.deliverables.map((d) => [d.id, d])),
      new Map(snap.assets.map((a) => [a.id, a])),
    );
    assert.ok(traversal.detectedCycles.length >= 2);
    assert.deepEqual(
      traversal.assetBindings.map((b) => b.assetId).sort(),
      ['AUD-1', 'AUD-2'],
    );

    const summary = evaluateCampaignClearance(snap);
    const ev = summary.launchEvaluations['L-1'];
    assert.equal(ev.isCleared, false);
    assert.deepEqual(ev.blockedAssetIds, ['AUD-2']);
    assert.equal(ev.violations[0].witness.formattedPath, 'MKT-1 → D-A → D-B → D-D → AUD-2');
    assert.deepEqual(summary.assetUsageIndex['AUD-2'].deliverableIds, ['D-A', 'D-B', 'D-C', 'D-D']);
  });

  it('detects 4D competitor exclusivity intersections across territory hierarchy and brand/launch categories', () => {
    const snap = makeBaseSnapshot();
    snap.assets[0].exclusivityRestrictions.push({
      id: 'excl-eu-auto',
      category: 'AUTOMOTIVE',
      competitorName: 'Veloce Motors',
      territories: ['EU'], // EU overlaps DACH!
      channels: ['PAID_SOCIAL'],
      validFromIso: '2026-01-10',
      validUntilIso: '2026-02-01',
      clauseReference: 'MSA §14.2',
    });

    // Not in AUTOMOTIVE category -> cleared
    assert.equal(evaluateLaunchClearance(snap, 'L-1').isCleared, true);

    // Add AUTOMOTIVE to launch -> clashes because EU ⊃ DACH & dates overlap
    snap.launches[0].competitorCategories = ['AUTOMOTIVE'];
    const clashEv = evaluateLaunchClearance(snap, 'L-1');
    assert.equal(clashEv.isCleared, false);
    assert.equal(clashEv.clearanceState, 'BLOCKED_EXCLUSIVITY');
    assert.equal(clashEv.hasExclusivityClash, true);
    assert.equal(clashEv.violations[0].competitorName, 'Veloce Motors');

    // Move exclusivity dates strictly outside launch window -> cleared
    snap.assets[0].exclusivityRestrictions[0].validFromIso = '2026-01-16';
    assert.equal(evaluateLaunchClearance(snap, 'L-1').isCleared, true);
  });

  it('detects every ClearanceCertificate tamper mode (forged digest, forged decision, tampered window, missing asset)', () => {
    const snap = makeBaseSnapshot();
    const ev = evaluateLaunchClearance(snap, 'L-1');
    const cert = ev.certificate;

    // 1. Forged digest
    const forgedDigest = { ...cert, digestSha256: 'f'.repeat(64) };
    const r1 = verifyClearanceCertificate(forgedDigest);
    assert.equal(r1.valid, false);
    assert.ok(r1.reasons.some((r) => /Digest mismatch/.test(r)));

    // 2. Forged decision / isCleared on a blocked launch
    snap.assets[0].releaseStatus = 'UNSIGNED';
    const blockedEv = evaluateLaunchClearance(snap, 'L-1');
    const forgedCleared = {
      ...blockedEv.certificate,
      decision: 'CLEARED' as const,
      clearanceState: 'CLEARED' as const,
    };
    const r2 = verifyClearanceCertificate(forgedCleared);
    assert.equal(r2.valid, false);
    assert.ok(r2.reasons.some((r) => /decision/.test(r)));

    // 3. Re-signed payload forging CLEARED while violationCount > 0
    const badPayload = blockedEv.certificate.canonicalPayload.replace(
      '"decision":"BLOCKED"',
      '"decision":"CLEARED"',
    );
    const r3 = verifyClearanceCertificate({
      ...blockedEv.certificate,
      decision: 'CLEARED',
      canonicalPayload: badPayload,
      digestSha256: sha256HexSync(badPayload),
    });
    assert.equal(r3.valid, false);
    assert.ok(r3.reasons.some((r) => /Forged CLEARED/.test(r)));

    // 4. Tampered launch window in snapshot invalidates certificate against snapshot
    const tamperedSnap = makeBaseSnapshot();
    tamperedSnap.launches[0].windowEndIso = '2026-02-15';
    const r4 = verifyClearanceCertificate(cert, tamperedSnap);
    assert.equal(r4.valid, false);
    assert.ok(r4.reasons.some((r) => /Snapshot re-evaluation digest/.test(r)));

    // 5. Missing asset removed from snapshot invalidates certificate against snapshot
    const missingAssetSnap = makeBaseSnapshot();
    missingAssetSnap.assets = [];
    const r5 = verifyClearanceCertificate(cert, missingAssetSnap);
    assert.equal(r5.valid, false);
  });
});
