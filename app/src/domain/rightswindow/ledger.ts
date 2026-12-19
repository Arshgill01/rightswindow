/**
 * RightsWindow — Tamper-Evident SHA-256 Audit Ledger & Time-Travel Replay Helpers
 *
 * Pure TypeScript — ZERO Forge or Node-only imports.
 * Verifies identically on the Forge backend and in the React 19 Custom UI browser bundle.
 */

import { evaluateCampaignClearance } from './clearance';
import { hashCanonicalSync } from './pureHash';
import type {
  AuditActionType,
  AuditEventDelta,
  AuditEventRecord,
  CampaignSnapshot,
  Id,
  IsoTimestamp,
  LedgerVerificationResult,
  ReplayFrame,
} from './types';

/** 64-character hex genesis parent hash for sequence #1. */
export const GENESIS_PREVIOUS_HASH = '0'.repeat(64);

export interface BuildAuditEventParams {
  campaignId: Id;
  sequence: number;
  timestampIso: IsoTimestamp;
  actorAccountId: string;
  actorDisplayName: string;
  actionType: AuditActionType;
  summary: string;
  snapshotRevision: number;
  previousHash: string;
  deltas: AuditEventDelta[];
  snapshotAfter?: CampaignSnapshot;
}

/**
 * Computes a deterministic SHA-256 stamp over the authoritative contents of a CampaignSnapshot
 * (excluding the `stamp` field itself so the stamp can be embedded without self-reference).
 */
export function computeSnapshotStamp(snapshot: Omit<CampaignSnapshot, 'stamp'> & { stamp?: string }): string {
  const { stamp: _ignored, ...rest } = snapshot;
  return hashCanonicalSync({
    version: 'rw-snap-v1',
    ...rest,
  });
}

/**
 * Computes the deterministic SHA-256 hash of an audit ledger record bound to `campaignId`,
 * `previousHash`, all event metadata/deltas, and (when present) the canonical hash of `snapshotAfter`.
 */
export function computeAuditEventHash(
  campaignId: Id,
  event: Omit<AuditEventRecord, 'eventHash'>,
): string {
  return hashCanonicalSync({
    version: 'rw-audit-v1',
    campaignId,
    sequence: event.sequence,
    timestampIso: event.timestampIso,
    actorAccountId: event.actorAccountId,
    actorDisplayName: event.actorDisplayName,
    actionType: event.actionType,
    summary: event.summary,
    snapshotRevision: event.snapshotRevision,
    previousHash: event.previousHash,
    deltas: event.deltas,
    snapshotAfterHash:
      event.snapshotAfter !== undefined ? hashCanonicalSync(event.snapshotAfter) : null,
  });
}

/** Builds a signed SHA-256 `AuditEventRecord`. */
export function buildAuditEvent(params: BuildAuditEventParams): AuditEventRecord {
  const body: Omit<AuditEventRecord, 'eventHash'> = {
    sequence: params.sequence,
    timestampIso: params.timestampIso,
    actorAccountId: params.actorAccountId,
    actorDisplayName: params.actorDisplayName,
    actionType: params.actionType,
    summary: params.summary,
    snapshotRevision: params.snapshotRevision,
    previousHash: params.previousHash,
    deltas: params.deltas,
    ...(params.snapshotAfter !== undefined ? { snapshotAfter: params.snapshotAfter } : {}),
  };

  return {
    ...body,
    eventHash: computeAuditEventHash(params.campaignId, body),
  };
}

/** Appends a new hash-chained `AuditEventRecord` onto an existing sequence of events. */
export function appendAuditEvent(
  campaignId: Id,
  existingEvents: readonly AuditEventRecord[],
  params: Omit<BuildAuditEventParams, 'campaignId' | 'sequence' | 'previousHash'>,
): AuditEventRecord {
  const last = existingEvents[existingEvents.length - 1];
  const sequence = last ? last.sequence + 1 : 1;
  const previousHash = last ? last.eventHash : GENESIS_PREVIOUS_HASH;
  return buildAuditEvent({
    ...params,
    campaignId,
    sequence,
    previousHash,
  });
}

/**
 * Verifies an entire append-only SHA-256 audit ledger chain.
 * Detects altered payloads, single-bit flips, deleted first/middle blocks,
 * inserted blocks, reordered blocks, duplicate sequences, and broken links.
 */
export function verifyAuditChain(
  campaignId: Id,
  events: readonly AuditEventRecord[],
): LedgerVerificationResult {
  const failures: LedgerVerificationResult['failures'] = [];

  if (events.length === 0) {
    return {
      campaignId,
      valid: true,
      checkedEventCount: 0,
      headEventHash: GENESIS_PREVIOUS_HASH,
      failures,
    };
  }

  let expectedPreviousHash = GENESIS_PREVIOUS_HASH;

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const expectedSequence = i + 1;

    if (event.sequence !== expectedSequence) {
      failures.push({
        sequence: event.sequence,
        reason: `Sequence discontinuity at index ${i}: expected #${expectedSequence}, found #${event.sequence}.`,
      });
    }

    if (event.previousHash !== expectedPreviousHash) {
      failures.push({
        sequence: event.sequence,
        reason: `Broken chain link at #${event.sequence}: previousHash does not match prior eventHash.`,
        expectedHash: expectedPreviousHash,
        actualHash: event.previousHash,
      });
    }

    const expectedEventHash = computeAuditEventHash(campaignId, event);
    if (event.eventHash !== expectedEventHash) {
      failures.push({
        sequence: event.sequence,
        reason: `Payload hash mismatch at #${event.sequence}: event contents or snapshot were modified.`,
        expectedHash: expectedEventHash,
        actualHash: event.eventHash,
      });
    }

    expectedPreviousHash = event.eventHash;
  }

  return {
    campaignId,
    valid: failures.length === 0,
    checkedEventCount: events.length,
    headEventHash: events[events.length - 1].eventHash,
    failures,
  };
}

/**
 * Constructs a deterministic `ReplayFrame` for Time-Travel Replay at the requested sequence.
 * Falls back to the nearest earlier event carrying `snapshotAfter` if the target event has none.
 */
export function buildReplayFrame(
  campaignId: Id,
  events: readonly AuditEventRecord[],
  sequence: number,
  fallbackSnapshot?: CampaignSnapshot,
): ReplayFrame | null {
  const idx = events.findIndex((e) => e.sequence === sequence);
  if (idx === -1) return null;

  const event = events[idx];
  let snapshot: CampaignSnapshot | undefined = event.snapshotAfter;
  if (!snapshot) {
    for (let i = idx - 1; i >= 0; i--) {
      if (events[i].snapshotAfter) {
        snapshot = events[i].snapshotAfter;
        break;
      }
    }
  }
  if (!snapshot) {
    snapshot = fallbackSnapshot;
  }
  if (!snapshot) return null;

  const clearanceSummary = evaluateCampaignClearance(snapshot, {
    evaluatedAtIso: event.timestampIso,
  });

  return {
    campaignId,
    sequence: event.sequence,
    totalEvents: events.length,
    event,
    snapshot,
    clearanceSummary,
  };
}
