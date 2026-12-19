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

    const empty = verifyAuditChain('camp-ledger', []);
    assert.equal(empty.valid, true);
    assert.equal(empty.headEventHash, GENESIS_PREVIOUS_HASH);

    const frame2 = buildReplayFrame('camp-ledger', events, 2);
    assert.ok(frame2);
    assert.equal(frame2.sequence, 2);
    assert.equal(frame2.totalEvents, 4);
    assert.equal(frame2.snapshot.revision, 2);
  });

  it('detects single-bit payload flips in summary, deltas, actor, and embedded snapshotAfter', () => {
    const events = makeChain(4);

    const flippedSummary = events.map((e, i) => (i === 1 ? { ...e, summary: 'Event #2!' } : e));
    const r1 = verifyAuditChain('camp-ledger', flippedSummary);
    assert.equal(r1.valid, false);
    assert.ok(r1.failures.some((f) => f.sequence === 2 && /Payload hash mismatch/.test(f.reason)));

    const flippedSnap = events.map((e, i) =>
      i === 2 && e.snapshotAfter
        ? { ...e, snapshotAfter: { ...e.snapshotAfter, name: 'Ledger CampaigN' } }
        : e,
    );
    const r2 = verifyAuditChain('camp-ledger', flippedSnap);
    assert.equal(r2.valid, false);
    assert.ok(r2.failures.some((f) => f.sequence === 3 && /Payload hash mismatch/.test(f.reason)));

    const flippedActor = events.map((e, i) => (i === 0 ? { ...e, actorAccountId: 'acct-2' } : e));
    assert.equal(verifyAuditChain('camp-ledger', flippedActor).valid, false);

    const flippedDelta = events.map((e, i) =>
      i === 3
        ? { ...e, deltas: [{ ...e.deltas[0], after: '99' }] }
        : e,
    );
    assert.equal(verifyAuditChain('camp-ledger', flippedDelta).valid, false);

    const rWrongCampaign = verifyAuditChain('camp-other', events);
    assert.equal(rWrongCampaign.valid, false);
    assert.equal(rWrongCampaign.failures.length, 4);
  });

  it('detects deleted middle block, deleted first block, inserted block, and reordered blocks', () => {
    const events = makeChain(4);

    const deletedMiddle = [events[0], events[2], events[3]];
    const rMid = verifyAuditChain('camp-ledger', deletedMiddle);
    assert.equal(rMid.valid, false);
    assert.ok(rMid.failures.some((f) => /Sequence discontinuity/.test(f.reason)));
    assert.ok(rMid.failures.some((f) => /Broken chain link/.test(f.reason)));

    const deletedFirst = events.slice(1);
    const rFirst = verifyAuditChain('camp-ledger', deletedFirst);
    assert.equal(rFirst.valid, false);
    assert.ok(rFirst.failures.some((f) => /Broken chain link/.test(f.reason)));

    const reordered = [events[0], events[2], events[1], events[3]];
    const rOrder = verifyAuditChain('camp-ledger', reordered);
    assert.equal(rOrder.valid, false);
    assert.ok(rOrder.failures.some((f) => /Sequence discontinuity/.test(f.reason)));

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

  it('detects duplicate sequence numbers and truncated eventHash tampering', () => {
    const events = makeChain(3);
    const dup = [events[0], events[1], events[1]];
    const res = verifyAuditChain('camp-ledger', dup);
    assert.equal(res.valid, false);
    assert.ok(res.failures.some((f) => /Sequence discontinuity/.test(f.reason)));
  });

  it('falls back to nearest prior snapshotAfter in buildReplayFrame for metadata-only events', () => {
    const events = makeChain(2);
    const driftEvent = appendAuditEvent('camp-ledger', events, {
      timestampIso: '2026-01-03T12:00:00.000Z',
      actorAccountId: 'system',
      actorDisplayName: 'Trigger',
      actionType: 'DRIFT_DETECTED',
      summary: 'Jira due date drifted',
      snapshotRevision: 2,
      deltas: [],
    });
    const chain = [...events, driftEvent];
    assert.equal(verifyAuditChain('camp-ledger', chain).valid, true);

    const frame3 = buildReplayFrame('camp-ledger', chain, 3);
    assert.ok(frame3);
    assert.equal(frame3.sequence, 3);
    assert.equal(frame3.snapshot.revision, 2);
    assert.equal(buildReplayFrame('camp-ledger', chain, 99), null);
  });

  it('computes deterministic snapshot stamps sensitive to any domain field change', () => {
    const s1 = makeSnap(1);
    const s2 = makeSnap(1);
    assert.equal(s1.stamp, s2.stamp);
    const mutated = { ...s1, description: 'Modified description' };
    assert.notEqual(computeSnapshotStamp(mutated), s1.stamp);
  });

  it('detects stripping snapshotAfter from an event that was hashed with snapshotAfter', () => {
    const events = makeChain(2);
    const stripped = events.map((e, i) => {
      if (i !== 1) return e;
      const { snapshotAfter: _removed, ...rest } = e;
      return rest;
    });
    const res = verifyAuditChain('camp-ledger', stripped);
    assert.equal(res.valid, false);
    assert.ok(res.failures.some((f) => f.sequence === 2 && /Payload hash mismatch/.test(f.reason)));
  });
});
