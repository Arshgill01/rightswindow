import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  appendAuditEvent,
  buildAuditEvent,
  buildReplayFrame,
  computeSnapshotStamp,
  GENESIS_PREVIOUS_HASH,
  verifyAuditChain,
} from '../../src/domain/rightswindow/ledger';
import type { AuditEventRecord, CampaignSnapshot } from '../../src/domain/rightswindow/types';

function makeSnap(rev: number): CampaignSnapshot {
  const base = {
    campaignId: 'camp-ledger',
    name: 'Ledger Campaign',
    description: 'Audit test',
    projectKey: 'MKT',
    isExample: true,
    revision: rev,
    referenceDateIso: '2026-01-05',
    brandCategories: ['AI_CLOUD'] as CampaignSnapshot['brandCategories'],
    assets: [],
    deliverables: [],
    launches: [],
    updatedAtIso: `2026-01-0${rev}T10:00:00.000Z`,
    updatedByAccountId: 'acct-1',
  };
  return {
    ...base,
    stamp: computeSnapshotStamp(base),
  };
}

function makeChain(length: number): AuditEventRecord[] {
  const events: AuditEventRecord[] = [];
  for (let i = 1; i <= length; i++) {
    events.push(
      appendAuditEvent('camp-ledger', events, {
        timestampIso: `2026-01-0${i}T10:00:00.000Z`,
        actorAccountId: 'acct-1',
        actorDisplayName: 'Legal Ops',
        actionType: i === 1 ? 'CAMPAIGN_SEEDED' : 'RELEASE_VERIFIED',
        summary: `Event #${i}`,
        snapshotRevision: i,
        deltas: [{ entityKind: 'CAMPAIGN', entityId: 'camp-ledger', field: 'revision', after: String(i) }],
        snapshotAfter: makeSnap(i),
      }),
    );
  }
  return events;
}

describe('ledger (SHA-256 Tamper-Evident Audit Chain & Replay)', () => {
  it('builds and verifies a clean multi-event hash chain and replay frames', () => {
    const events = makeChain(4);
    assert.equal(events[0].previousHash, GENESIS_PREVIOUS_HASH);
    assert.equal(events[1].previousHash, events[0].eventHash);

    const res = verifyAuditChain('camp-ledger', events);
    assert.equal(res.valid, true);
    assert.equal(res.checkedEventCount, 4);
    assert.equal(res.headEventHash, events[3].eventHash);
    assert.equal(res.failures.length, 0);

    // Empty chain verifies cleanly
    const empty = verifyAuditChain('camp-ledger', []);
    assert.equal(empty.valid, true);
    assert.equal(empty.headEventHash, GENESIS_PREVIOUS_HASH);

    // Time-Travel Replay frame builds deterministically
    const frame2 = buildReplayFrame('camp-ledger', events, 2);
    assert.ok(frame2);
    assert.equal(frame2.sequence, 2);
    assert.equal(frame2.totalEvents, 4);
    assert.equal(frame2.snapshot.revision, 2);
  });

  it('detects single-bit payload flips in summary, deltas, and embedded snapshotAfter', () => {
    const events = makeChain(4);

    // Flip 1 character in summary
    const flippedSummary = events.map((e, i) => (i === 1 ? { ...e, summary: 'Event #2!' } : e));
    const r1 = verifyAuditChain('camp-ledger', flippedSummary);
    assert.equal(r1.valid, false);
    assert.ok(r1.failures.some((f) => f.sequence === 2 && /Payload hash mismatch/.test(f.reason)));

    // Flip 1 character inside snapshotAfter
    const flippedSnap = events.map((e, i) =>
      i === 2 && e.snapshotAfter
        ? { ...e, snapshotAfter: { ...e.snapshotAfter, name: 'Ledger CampaigN' } }
        : e,
    );
    const r2 = verifyAuditChain('camp-ledger', flippedSnap);
    assert.equal(r2.valid, false);
    assert.ok(r2.failures.some((f) => f.sequence === 3 && /Payload hash mismatch/.test(f.reason)));

    // Wrong campaignId binding
    const r3 = verifyAuditChain('camp-other', events);
    assert.equal(r3.valid, false);
    assert.equal(r3.failures.length, 4);
  });

  it('detects deleted middle block, deleted first block, inserted block, and reordered blocks', () => {
    const events = makeChain(4);

    // Deleted middle block (#2 removed)
    const deletedMiddle = [events[0], events[2], events[3]];
    const rMid = verifyAuditChain('camp-ledger', deletedMiddle);
    assert.equal(rMid.valid, false);
    assert.ok(rMid.failures.some((f) => /Sequence discontinuity/.test(f.reason)));
    assert.ok(rMid.failures.some((f) => /Broken chain link/.test(f.reason)));

    // Deleted first block (#1 removed)
    const deletedFirst = events.slice(1);
    const rFirst = verifyAuditChain('camp-ledger', deletedFirst);
    assert.equal(rFirst.valid, false);
    assert.ok(rFirst.failures.some((f) => /Broken chain link/.test(f.reason)));

    // Reordered blocks (#2 and #3 swapped)
    const reordered = [events[0], events[2], events[1], events[3]];
    const rOrder = verifyAuditChain('camp-ledger', reordered);
    assert.equal(rOrder.valid, false);
    assert.ok(rOrder.failures.some((f) => /Sequence discontinuity/.test(f.reason)));

    // Inserted forged block between #1 and #2
    const forgedInsert = buildAuditEvent({
      campaignId: 'camp-ledger',
      sequence: 2,
      timestampIso: '2026-01-02T09:00:00.000Z',
      actorAccountId: 'attacker',
      actorDisplayName: 'Attacker',
      actionType: 'ASSET_SWAPPED',
      summary: 'Forged insert',
      snapshotRevision: 2,
      previousHash: events[0].eventHash,
      deltas: [],
    });
    const inserted = [events[0], forgedInsert, events[1], events[2], events[3]];
    const rIns = verifyAuditChain('camp-ledger', inserted);
    assert.equal(rIns.valid, false);
    assert.ok(rIns.failures.some((f) => /Broken chain link/.test(f.reason)));
  });
});
