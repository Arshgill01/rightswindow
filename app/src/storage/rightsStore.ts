import { createHash, randomUUID } from 'node:crypto';
import { Filter, FilterConditions, kvs } from '@forge/kvs';
import type {
  AuditEventRecord,
  CampaignSnapshot,
  DriftAlertSummary,
  Id,
  IsoTimestamp,
  PresetId,
  StagedRemediationDraft,
} from '../domain/rightswindow/types';
import { RightsServiceError } from '../services/authErrors';

// ---------------------------------------------------------------------------
// Custom Entity Records (matches app/manifest.yml app.storage.entities)
// ---------------------------------------------------------------------------

export const ENTITY_HEAD = 'rw-head' as const;
export const ENTITY_EVENT = 'rw-event' as const;
export const ENTITY_COMMAND = 'rw-command' as const;
export const ENTITY_OUTBOX = 'rw-outbox' as const;

export type RightsEntityName =
  | typeof ENTITY_HEAD
  | typeof ENTITY_EVENT
  | typeof ENTITY_COMMAND
  | typeof ENTITY_OUTBOX;

export interface RwHeadEntity {
  stamp: string;
  revision: number;
  eventCount?: number;
  manifestHash: string;
  eventHash: string;
  projectKey: string;
  isExample: boolean;
}

export interface StoredAuditEventBody {
  sequence: number;
  timestampIso: IsoTimestamp;
  actorAccountId: string;
  actorDisplayName: string;
  actionType: AuditEventRecord['actionType'];
  summary: string;
  snapshotRevision: number;
  previousHash: string;
  eventHash: string;
  deltas: AuditEventRecord['deltas'];
  /** Set ONLY when event.snapshotAfter was hashed into eventHash (exact SHA-256 verification). */
  snapshotManifestHash?: string;
  /** Fallback head manifest hash used purely for Time-Travel Replay when event had no snapshotAfter. */
  replayFallbackManifestHash?: string;
}

export interface RwEventEntity {
  stamp: string;
  sequence: number;
  previousHash: string;
  eventHash: string;
  body: StoredAuditEventBody;
}

export interface RwCommandEntity {
  stamp: string;
  requestHash: string;
  result: unknown;
}

export interface OutboxRecordPayload {
  outboxId: string;
  campaignId: Id;
  kind: 'PROJECT_CLEARANCE_PROPERTY' | 'POST_RECEIPT_COMMENT' | 'SYNC_JIRA_DUE_DATE' | 'SYNC_JQL_INDEX';
  issueKey?: string;
  launchId?: Id;
  createdAtIso: IsoTimestamp;
  updatedAtIso: IsoTimestamp;
  attempts: number;
  lastError?: string;
  data?: Record<string, unknown>;
}

export interface RwOutboxEntity {
  stamp: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  payload: OutboxRecordPayload;
}

// ---------------------------------------------------------------------------
// Content-Addressed Blobs, Metadata & Index Types (<240 KiB KVS safe)
// ---------------------------------------------------------------------------

export interface CampaignIndexEntry {
  campaignId: Id;
  name: string;
  projectKey: string;
  isExample: boolean;
  presetId?: PresetId;
  createdByAccountId: string;
  updatedAtIso: IsoTimestamp;
}

interface CampaignIndexDoc {
  campaigns: CampaignIndexEntry[];
  updatedAtIso: IsoTimestamp;
}

export interface IssueBindingEntry {
  campaignId: Id;
  launchId: Id;
  issueId?: string;
  issueKey: string;
}

interface IssueBindingsDoc {
  byIssueKey: Record<string, IssueBindingEntry>;
  updatedAtIso: IsoTimestamp;
}

export interface CampaignJqlProjection {
  campaignId: Id;
  blockedIssueKeys: string[];
  byAssetId: Record<string, string[]>;
  updatedAtIso: IsoTimestamp;
}

interface GlobalJqlBlockedDoc {
  issueKeys: string[];
  updatedAtIso: IsoTimestamp;
}

interface GlobalJqlAssetsDoc {
  byAssetId: Record<string, string[]>;
  updatedAtIso: IsoTimestamp;
}

export interface ManifestBlobDescriptor {
  hash: string;
  chunkCount: number;
}

export interface CampaignMeta {
  campaignId: Id;
  createdByAccountId: string;
  coordinatorAccountIds: string[];
  eventCount: number;
  /** Every immutable content-addressed manifest blob & chunk count written for GC. */
  manifestBlobs: Record<string, number>;
  /** Ring-buffered rw-command IDs keeping meta and entity usage bounded (<240 KiB). */
  commandRing: string[];
  /** Ring-buffered rw-outbox IDs keeping meta bounded (<240 KiB). */
  outboxRing: string[];
  updatedAtIso: IsoTimestamp;
}

export interface StoredDraftRecord {
  draft: StagedRemediationDraft;
  pinnedManifestHash: string;
  pinnedTopologyHash: string;
}

interface CampaignDraftsDoc {
  drafts: StoredDraftRecord[];
  updatedAtIso: IsoTimestamp;
}

interface CampaignDriftsDoc {
  alerts: DriftAlertSummary[];
  updatedAtIso: IsoTimestamp;
}

interface ChunkedBlobEnvelope {
  __rwChunked: true;
  chunkCount: number;
  totalBytes: number;
}

// ---------------------------------------------------------------------------
// Driver Abstraction (Forge KVS in prod; test-only drivers live under tests/)
// ---------------------------------------------------------------------------

export interface EntityCondition {
  field: string;
  op: 'equalTo' | 'notExists';
  value?: string | number | boolean;
}

export interface TransactionSetOp {
  key: string;
  value: unknown;
  entityName?: RightsEntityName;
  condition?: EntityCondition;
}

export interface TransactionDeleteOp {
  key: string;
  entityName?: RightsEntityName;
  condition?: EntityCondition;
}

export interface TransactionCheckOp {
  key: string;
  entityName: RightsEntityName;
  condition: EntityCondition;
}

export interface RightsKvsDriver {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  getEntity<T>(entityName: RightsEntityName, key: string): Promise<T | undefined>;
  setEntity<T>(entityName: RightsEntityName, key: string, value: T): Promise<void>;
  deleteEntity(entityName: RightsEntityName, key: string): Promise<void>;
  transact(ops: {
    sets?: TransactionSetOp[];
    deletes?: TransactionDeleteOp[];
    checks?: TransactionCheckOp[];
  }): Promise<void>;
}

function isTransactionConflictError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    code?: unknown;
    message?: unknown;
    name?: unknown;
    responseDetails?: { status?: unknown };
  };
  const code = String(e.code ?? '').toUpperCase();
  const message = String(e.message ?? '').toLowerCase();
  const status = e.responseDetails?.status;
  return (
    status === 409 ||
    code.includes('CONFLICT') ||
    code.includes('CONDITION') ||
    code.includes('TRANSACTION') ||
    message.includes('condition') ||
    message.includes('conflict') ||
    message.includes('check failed') ||
    message.includes('stale')
  );
}

function buildForgeFilter(condition: EntityCondition) {
  const f = new Filter<Record<string, unknown>>();
  if (condition.op === 'notExists') {
    return f.and(condition.field, FilterConditions.notExists());
  }
  return f.and(condition.field, FilterConditions.equalTo(condition.value as string | number | boolean));
}

export function createForgeKvsDriver(): RightsKvsDriver {
  return {
    async get<T>(key: string): Promise<T | undefined> {
      return kvs.get<T>(key);
    },
    async set<T>(key: string, value: T): Promise<void> {
      await kvs.set(key, value);
    },
    async delete(key: string): Promise<void> {
      await kvs.delete(key);
    },
    async getEntity<T>(entityName: RightsEntityName, key: string): Promise<T | undefined> {
      return kvs.entity<T>(entityName).get(key);
    },
    async setEntity<T>(entityName: RightsEntityName, key: string, value: T): Promise<void> {
      await kvs.entity<T>(entityName).set(key, value);
    },
    async deleteEntity(entityName: RightsEntityName, key: string): Promise<void> {
      await kvs.entity(entityName).delete(key);
    },
    async transact(ops): Promise<void> {
      const tx = kvs.transact();
      for (const s of ops.sets ?? []) {
        if (s.entityName) {
          tx.set<Record<string, unknown>>(s.key, s.value as Record<string, unknown>, {
            entityName: s.entityName,
            ...(s.condition ? { conditions: buildForgeFilter(s.condition) } : {}),
          });
        } else {
          tx.set(s.key, s.value);
        }
      }
      for (const d of ops.deletes ?? []) {
        if (d.entityName) {
          tx.delete(d.key, {
            entityName: d.entityName,
            ...(d.condition ? { conditions: buildForgeFilter(d.condition) } : {}),
          });
        } else {
          tx.delete(d.key);
        }
      }
      for (const c of ops.checks ?? []) {
        tx.check(c.key, {
          entityName: c.entityName,
          conditions: buildForgeFilter(c.condition),
        });
      }
      await tx.execute();
    },
  };
}

// ---------------------------------------------------------------------------
// Key & Canonical Hash Helpers
// ---------------------------------------------------------------------------

const MAX_BLOB_BYTES = 180_000; // Safe margin beneath Forge's 240 KiB KVS value limit
const MAX_COMMAND_RING = 96;
const MAX_OUTBOX_RING = 64;
const MAX_DRAFTS = 48;
const MAX_DRIFTS = 48;

const KEY_INDEX_CAMPAIGNS = 'rw:index:campaigns';
const KEY_INDEX_ISSUE_BINDINGS = 'rw:index:issue-bindings';
const KEY_INDEX_JQL_BLOCKED = 'rw:index:jql-blocked';
const KEY_INDEX_JQL_ASSETS = 'rw:index:jql-assets';

function sanitizeKeyPart(raw: string): string {
  const cleaned = String(raw ?? '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return cleaned.length > 0 ? cleaned : 'empty';
}

export function headEntityKey(campaignId: Id): string {
  return `head:${sanitizeKeyPart(campaignId)}`;
}

export function eventEntityKey(campaignId: Id, sequence: number): string {
  return `evt:${sanitizeKeyPart(campaignId)}:${String(sequence).padStart(8, '0')}`;
}

export function commandEntityKey(campaignId: Id, commandId: Id): string {
  return `cmd:${sanitizeKeyPart(campaignId)}:${sanitizeKeyPart(commandId)}`;
}

export function outboxEntityKey(campaignId: Id, outboxId: Id): string {
  return `out:${sanitizeKeyPart(campaignId)}:${sanitizeKeyPart(outboxId)}`;
}

export function manifestBlobKey(campaignId: Id, manifestHash: string): string {
  return `rw:camp:${sanitizeKeyPart(campaignId)}:manifest:${sanitizeKeyPart(manifestHash)}`;
}

export function manifestChunkKey(campaignId: Id, manifestHash: string, chunkIndex: number): string {
  return `${manifestBlobKey(campaignId, manifestHash)}:chunk:${chunkIndex}`;
}

function metaKey(campaignId: Id): string {
  return `rw:camp:${sanitizeKeyPart(campaignId)}:meta`;
}

function draftsKey(campaignId: Id): string {
  return `rw:camp:${sanitizeKeyPart(campaignId)}:drafts`;
}

function driftsKey(campaignId: Id): string {
  return `rw:camp:${sanitizeKeyPart(campaignId)}:drifts`;
}

function campaignJqlKey(campaignId: Id): string {
  return `rw:jql:camp:${sanitizeKeyPart(campaignId)}`;
}

/** Deterministic recursive-sorted JSON serialization for content addressing. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function computeManifestHash(snapshot: CampaignSnapshot): string {
  return sha256Hex(canonicalJson(snapshot));
}

/**
 * Computes a structural hash over the campaign's clearance graph (launches,
 * deliverables, assets, reference date, brand categories) independent of stamp
 * or workflow-gate metadata, used to pin staged remediation drafts.
 */
export function computeTopologyHash(snapshot: CampaignSnapshot): string {
  return sha256Hex(
    canonicalJson({
      campaignId: snapshot.campaignId,
      referenceDateIso: snapshot.referenceDateIso,
      brandCategories: snapshot.brandCategories,
      assets: snapshot.assets,
      deliverables: snapshot.deliverables,
      launches: snapshot.launches.map((l) => ({
        id: l.id,
        launchCode: l.launchCode,
        territories: l.territories,
        channels: l.channels,
        windowStartIso: l.windowStartIso,
        windowEndIso: l.windowEndIso,
        mediaBudgetUsd: l.mediaBudgetUsd,
        sliceBudgets: l.sliceBudgets,
        deliverableIds: l.deliverableIds,
        dependsOnLaunchIds: l.dependsOnLaunchIds,
        competitorCategories: l.competitorCategories,
      })),
    }),
  );
}

export function computeRequestHash(payload: unknown): string {
  return sha256Hex(canonicalJson(payload));
}

export function generateStamp(): string {
  return `st_${Date.now().toString(36)}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

// ---------------------------------------------------------------------------
// RightsStore — Optimistic CAS + Content-Addressed Snapshots + Full GC
// ---------------------------------------------------------------------------

export interface LoadedCampaignRecord {
  head: RwHeadEntity;
  snapshot: CampaignSnapshot;
  meta: CampaignMeta;
}

export interface SeedCampaignInput {
  snapshot: CampaignSnapshot;
  genesisEvents: AuditEventRecord[];
  createdByAccountId: string;
  jqlProjection: Omit<CampaignJqlProjection, 'campaignId' | 'updatedAtIso'>;
}

export interface CommitMutationInput {
  campaignId: Id;
  expectedStamp: string;
  nextSnapshot: CampaignSnapshot;
  events: AuditEventRecord[];
  command?: {
    commandId: Id;
    requestHash: string;
    resultSummary: unknown;
  };
  outboxItems?: RwOutboxEntity[];
  jqlProjection?: Omit<CampaignJqlProjection, 'campaignId' | 'updatedAtIso'>;
}

export interface AppendEventInput {
  campaignId: Id;
  expectedStamp: string;
  event: AuditEventRecord;
  command?: {
    commandId: Id;
    requestHash: string;
    resultSummary: unknown;
  };
  stagedDraft?: StoredDraftRecord;
  driftAlert?: DriftAlertSummary;
  outboxItems?: RwOutboxEntity[];
}

export interface DeleteCampaignGcReport {
  campaignId: Id;
  deletedManifestBlobs: number;
  deletedManifestChunks: number;
  deletedEvents: number;
  deletedCommands: number;
  deletedOutbox: number;
}

export class RightsStore {
  private readonly driver: RightsKvsDriver;

  constructor(driver: RightsKvsDriver = createForgeKvsDriver()) {
    this.driver = driver;
  }

  // ---- Content-Addressed Immutable Snapshot Blobs -------------------------

  private async writeManifestBlob(
    campaignId: Id,
    snapshot: CampaignSnapshot,
  ): Promise<{ hash: string; chunkCount: number }> {
    const hash = computeManifestHash(snapshot);
    const key = manifestBlobKey(campaignId, hash);
    const serialized = JSON.stringify(snapshot);
    const byteLength = Buffer.byteLength(serialized, 'utf8');

    if (byteLength <= MAX_BLOB_BYTES) {
      await this.driver.set(key, snapshot);
      return { hash, chunkCount: 0 };
    }

    // Transparent UTF-8 safe string chunking beneath Forge's 240 KiB KVS limit
    const maxCharsPerChunk = Math.floor(MAX_BLOB_BYTES / 2);
    const chunks: string[] = [];
    for (let offset = 0; offset < serialized.length; offset += maxCharsPerChunk) {
      chunks.push(serialized.slice(offset, offset + maxCharsPerChunk));
    }

    await Promise.all(
      chunks.map((chunk, idx) =>
        this.driver.set(manifestChunkKey(campaignId, hash, idx), chunk),
      ),
    );
    const envelope: ChunkedBlobEnvelope = {
      __rwChunked: true,
      chunkCount: chunks.length,
      totalBytes: byteLength,
    };
    await this.driver.set(key, envelope);
    return { hash, chunkCount: chunks.length };
  }

  private async deleteManifestBlob(
    campaignId: Id,
    hash: string,
    chunkCount: number,
  ): Promise<{ chunksDeleted: number }> {
    const key = manifestBlobKey(campaignId, hash);
    let actualChunkCount = chunkCount;
    if (actualChunkCount === 0) {
      const raw = await this.driver.get<CampaignSnapshot | ChunkedBlobEnvelope>(key);
      if (raw && typeof raw === 'object' && '__rwChunked' in raw && raw.__rwChunked === true) {
        actualChunkCount = raw.chunkCount;
      }
    }
    const deletes: Promise<void>[] = [this.driver.delete(key)];
    for (let i = 0; i < actualChunkCount; i += 1) {
      deletes.push(this.driver.delete(manifestChunkKey(campaignId, hash, i)));
    }
    await Promise.all(deletes);
    return { chunksDeleted: actualChunkCount };
  }

  async loadSnapshotByManifestHash(
    campaignId: Id,
    manifestHash: string,
  ): Promise<CampaignSnapshot | undefined> {
    const key = manifestBlobKey(campaignId, manifestHash);
    const raw = await this.driver.get<CampaignSnapshot | ChunkedBlobEnvelope>(key);
    if (!raw) return undefined;
    if (typeof raw === 'object' && '__rwChunked' in raw && raw.__rwChunked === true) {
      const chunks = await Promise.all(
        Array.from({ length: raw.chunkCount }, (_, idx) =>
          this.driver.get<string>(manifestChunkKey(campaignId, manifestHash, idx)),
        ),
      );
      if (chunks.some((c) => typeof c !== 'string')) {
        return undefined;
      }
      return JSON.parse(chunks.join('')) as CampaignSnapshot;
    }
    return raw as CampaignSnapshot;
  }

  // ---- Campaign Index & Head Reads ----------------------------------------

  async listCampaignIndex(): Promise<CampaignIndexEntry[]> {
    const doc = await this.driver.get<CampaignIndexDoc>(KEY_INDEX_CAMPAIGNS);
    return doc?.campaigns ?? [];
  }

  async getHead(campaignId: Id): Promise<RwHeadEntity | undefined> {
    return this.driver.getEntity<RwHeadEntity>(ENTITY_HEAD, headEntityKey(campaignId));
  }

  async getMeta(campaignId: Id): Promise<CampaignMeta | undefined> {
    return this.driver.get<CampaignMeta>(metaKey(campaignId));
  }

  async loadCampaign(campaignId: Id): Promise<LoadedCampaignRecord | undefined> {
    const [head, meta] = await Promise.all([
      this.getHead(campaignId),
      this.getMeta(campaignId),
    ]);
    if (!head) return undefined;
    const snapshot = await this.loadSnapshotByManifestHash(campaignId, head.manifestHash);
    if (!snapshot) return undefined;

    const authoritativeEventCount =
      typeof head.eventCount === 'number'
        ? head.eventCount
        : (meta?.eventCount ?? 0);

    const resolvedMeta: CampaignMeta = meta
      ? {
          ...meta,
          eventCount: Math.max(meta.eventCount, authoritativeEventCount),
        }
      : {
          campaignId,
          createdByAccountId: snapshot.updatedByAccountId,
          coordinatorAccountIds: [snapshot.updatedByAccountId],
          eventCount: authoritativeEventCount,
          manifestBlobs: { [head.manifestHash]: 0 },
          commandRing: [],
          outboxRing: [],
          updatedAtIso: snapshot.updatedAtIso,
        };
    const normalizedHead: RwHeadEntity = {
      ...head,
      eventCount: authoritativeEventCount,
    };
    return { head: normalizedHead, snapshot, meta: resolvedMeta };
  }

  async isCoordinator(campaignId: Id, accountId: string): Promise<boolean> {
    if (!accountId) return false;
    const meta = await this.getMeta(campaignId);
    if (!meta) return false;
    if (meta.createdByAccountId === accountId) return true;
    return meta.coordinatorAccountIds.includes(accountId);
  }

  // ---- Idempotent Command Ledger ------------------------------------------

  async checkIdempotentCommand(
    campaignId: Id,
    commandId: Id,
    requestHash: string,
  ): Promise<{ hit: true; result: unknown } | { hit: false }> {
    const existing = await this.driver.getEntity<RwCommandEntity>(
      ENTITY_COMMAND,
      commandEntityKey(campaignId, commandId),
    );
    if (!existing) {
      return { hit: false };
    }
    if (existing.requestHash !== requestHash) {
      throw new RightsServiceError(
        'VALIDATION_ERROR',
        `Command ID "${commandId}" was already executed with a different request payload.`,
      );
    }
    return { hit: true, result: existing.result };
  }

  // ---- Atomic Campaign Seeding (4-Frame Genesis + CAS) --------------------

  async seedCampaignAtomically(input: SeedCampaignInput): Promise<LoadedCampaignRecord> {
    const { snapshot, genesisEvents, createdByAccountId, jqlProjection } = input;
    const campaignId = snapshot.campaignId;
    if (genesisEvents.length === 0) {
      throw new RightsServiceError('VALIDATION_ERROR', 'Seeding a campaign requires at least 1 genesis event.');
    }

    const writtenBlobs = new Map<string, number>();
    const eventEntities: Array<{ key: string; entity: RwEventEntity }> = [];

    try {
      // Write content-addressed immutable manifest blobs for every genesis frame + final snapshot
      for (const evt of genesisEvents) {
        let frameHash: string | undefined;
        if (evt.snapshotAfter) {
          const blob = await this.writeManifestBlob(campaignId, evt.snapshotAfter);
          writtenBlobs.set(blob.hash, blob.chunkCount);
          frameHash = blob.hash;
        }
        const body: StoredAuditEventBody = {
          sequence: evt.sequence,
          timestampIso: evt.timestampIso,
          actorAccountId: evt.actorAccountId,
          actorDisplayName: evt.actorDisplayName,
          actionType: evt.actionType,
          summary: evt.summary,
          snapshotRevision: evt.snapshotRevision,
          previousHash: evt.previousHash,
          eventHash: evt.eventHash,
          deltas: evt.deltas,
          ...(frameHash ? { snapshotManifestHash: frameHash } : {}),
        };
        eventEntities.push({
          key: eventEntityKey(campaignId, evt.sequence),
          entity: {
            stamp: snapshot.stamp,
            sequence: evt.sequence,
            previousHash: evt.previousHash,
            eventHash: evt.eventHash,
            body,
          },
        });
      }

      const finalBlob = await this.writeManifestBlob(campaignId, snapshot);
      writtenBlobs.set(finalBlob.hash, finalBlob.chunkCount);

      const lastEvent = genesisEvents[genesisEvents.length - 1];
      const nextHead: RwHeadEntity = {
        stamp: snapshot.stamp,
        revision: snapshot.revision,
        eventCount: lastEvent.sequence,
        manifestHash: finalBlob.hash,
        eventHash: lastEvent.eventHash,
        projectKey: snapshot.projectKey,
        isExample: snapshot.isExample,
      };

      const txSets: TransactionSetOp[] = [
        {
          key: headEntityKey(campaignId),
          value: nextHead,
          entityName: ENTITY_HEAD,
          condition: { field: 'stamp', op: 'notExists' },
        },
        ...eventEntities.map((item) => ({
          key: item.key,
          value: item.entity,
          entityName: ENTITY_EVENT,
          condition: { field: 'stamp', op: 'notExists' } as EntityCondition,
        })),
      ];

      await this.driver.transact({ sets: txSets });

      const manifestBlobs: Record<string, number> = {};
      for (const [hash, chunkCount] of writtenBlobs.entries()) {
        manifestBlobs[hash] = chunkCount;
      }

      const meta: CampaignMeta = {
        campaignId,
        createdByAccountId,
        coordinatorAccountIds: [createdByAccountId],
        eventCount: lastEvent.sequence,
        manifestBlobs,
        commandRing: [],
        outboxRing: [],
        updatedAtIso: snapshot.updatedAtIso,
      };

      await Promise.all([
        this.driver.set(metaKey(campaignId), meta),
        this.driver.set<CampaignDraftsDoc>(draftsKey(campaignId), {
          drafts: [],
          updatedAtIso: snapshot.updatedAtIso,
        }),
        this.driver.set<CampaignDriftsDoc>(driftsKey(campaignId), {
          alerts: [],
          updatedAtIso: snapshot.updatedAtIso,
        }),
        this.upsertCampaignIndexEntry({
          campaignId,
          name: snapshot.name,
          projectKey: snapshot.projectKey,
          isExample: snapshot.isExample,
          presetId: snapshot.presetId,
          createdByAccountId,
          updatedAtIso: snapshot.updatedAtIso,
        }),
        this.syncIssueBindingsForCampaign(snapshot),
      ]);

      // Must run after upsertCampaignIndexEntry so rebuildGlobalJqlIndexes sees this campaign
      await this.syncJqlProjectionForCampaign(campaignId, jqlProjection);

      return { head: nextHead, snapshot, meta };
    } catch (err) {
      // Clean up any speculative blobs if CAS creation failed (zero leaked KVS blobs)
      await Promise.all(
        Array.from(writtenBlobs.entries()).map(([hash, chunkCount]) =>
          this.deleteManifestBlob(campaignId, hash, chunkCount).catch(() => undefined),
        ),
      );
      if (isTransactionConflictError(err)) {
        throw new RightsServiceError(
          'STALE_SNAPSHOT',
          `Campaign "${campaignId}" already exists. Refresh or reset before reseeding.`,
        );
      }
      throw err;
    }
  }

  // ---- Optimistic CAS Mutation Commit -------------------------------------

  async commitMutationAtomically(input: CommitMutationInput): Promise<LoadedCampaignRecord> {
    const {
      campaignId,
      expectedStamp,
      nextSnapshot,
      events,
      command,
      outboxItems = [],
      jqlProjection,
    } = input;

    const [currentHead, currentMeta] = await Promise.all([
      this.getHead(campaignId),
      this.getMeta(campaignId),
    ]);
    const existingManifestHashes = new Set(Object.keys(currentMeta?.manifestBlobs ?? {}));
    const newlyWrittenBlobs = new Map<string, number>();

    try {
      const nextBlob = await this.writeManifestBlob(campaignId, nextSnapshot);
      if (!existingManifestHashes.has(nextBlob.hash)) {
        newlyWrittenBlobs.set(nextBlob.hash, nextBlob.chunkCount);
      }

      const eventSets: TransactionSetOp[] = [];
      for (const evt of events) {
        let exactSnapshotHash: string | undefined;
        if (evt.snapshotAfter) {
          const evtBlob = await this.writeManifestBlob(campaignId, evt.snapshotAfter);
          exactSnapshotHash = evtBlob.hash;
          if (!existingManifestHashes.has(evtBlob.hash)) {
            newlyWrittenBlobs.set(evtBlob.hash, evtBlob.chunkCount);
          }
        }
        const entity: RwEventEntity = {
          stamp: nextSnapshot.stamp,
          sequence: evt.sequence,
          previousHash: evt.previousHash,
          eventHash: evt.eventHash,
          body: {
            sequence: evt.sequence,
            timestampIso: evt.timestampIso,
            actorAccountId: evt.actorAccountId,
            actorDisplayName: evt.actorDisplayName,
            actionType: evt.actionType,
            summary: evt.summary,
            snapshotRevision: evt.snapshotRevision,
            previousHash: evt.previousHash,
            eventHash: evt.eventHash,
            deltas: evt.deltas,
            ...(exactSnapshotHash
              ? { snapshotManifestHash: exactSnapshotHash }
              : { replayFallbackManifestHash: nextBlob.hash }),
          },
        };
        eventSets.push({
          key: eventEntityKey(campaignId, evt.sequence),
          value: entity,
          entityName: ENTITY_EVENT,
          condition: { field: 'stamp', op: 'notExists' },
        });
      }

      const prevEventCount =
        typeof currentHead?.eventCount === 'number'
          ? currentHead.eventCount
          : (currentMeta?.eventCount ?? 0);
      const nextEventCount =
        events.length > 0
          ? Math.max(prevEventCount, events[events.length - 1].sequence)
          : prevEventCount;

      const latestEventHash =
        events.length > 0
          ? events[events.length - 1].eventHash
          : currentHead?.eventHash ?? '';

      const nextHead: RwHeadEntity = {
        stamp: nextSnapshot.stamp,
        revision: nextSnapshot.revision,
        eventCount: nextEventCount,
        manifestHash: nextBlob.hash,
        eventHash: latestEventHash,
        projectKey: nextSnapshot.projectKey,
        isExample: nextSnapshot.isExample,
      };

      const txSets: TransactionSetOp[] = [
        {
          key: headEntityKey(campaignId),
          value: nextHead,
          entityName: ENTITY_HEAD,
          condition: { field: 'stamp', op: 'equalTo', value: expectedStamp },
        },
        ...eventSets,
      ];

      if (command) {
        const cmdEntity: RwCommandEntity = {
          stamp: nextSnapshot.stamp,
          requestHash: command.requestHash,
          result: command.resultSummary,
        };
        txSets.push({
          key: commandEntityKey(campaignId, command.commandId),
          value: cmdEntity,
          entityName: ENTITY_COMMAND,
          condition: { field: 'stamp', op: 'notExists' },
        });
      }

      for (const outbox of outboxItems) {
        txSets.push({
          key: outboxEntityKey(campaignId, outbox.payload.outboxId),
          value: outbox,
          entityName: ENTITY_OUTBOX,
        });
      }

      await this.driver.transact({ sets: txSets });

      // Update campaign metadata & ring buffers
      const prevMeta: CampaignMeta = currentMeta ?? {
        campaignId,
        createdByAccountId: nextSnapshot.updatedByAccountId,
        coordinatorAccountIds: [nextSnapshot.updatedByAccountId],
        eventCount: 0,
        manifestBlobs: {},
        commandRing: [],
        outboxRing: [],
        updatedAtIso: nextSnapshot.updatedAtIso,
      };

      const updatedBlobs = { ...prevMeta.manifestBlobs };
      for (const [hash, chunkCount] of newlyWrittenBlobs.entries()) {
        updatedBlobs[hash] = chunkCount;
      }

      // Ring-buffered command list (<240 KiB safe) with eviction GC
      const nextCommandRing = [...prevMeta.commandRing];
      const evictedCommandIds: string[] = [];
      if (command && !nextCommandRing.includes(command.commandId)) {
        nextCommandRing.push(command.commandId);
        while (nextCommandRing.length > MAX_COMMAND_RING) {
          const oldest = nextCommandRing.shift();
          if (oldest) evictedCommandIds.push(oldest);
        }
      }

      // Ring-buffered outbox list (<240 KiB safe) with eviction GC
      const nextOutboxRing = [...prevMeta.outboxRing];
      const evictedOutboxIds: string[] = [];
      for (const item of outboxItems) {
        const id = item.payload.outboxId;
        if (!nextOutboxRing.includes(id)) {
          nextOutboxRing.push(id);
          while (nextOutboxRing.length > MAX_OUTBOX_RING) {
            const oldest = nextOutboxRing.shift();
            if (oldest) evictedOutboxIds.push(oldest);
          }
        }
      }

      const maxSeq =
        events.length > 0
          ? Math.max(prevMeta.eventCount, events[events.length - 1].sequence)
          : prevMeta.eventCount;

      const updatedMeta: CampaignMeta = {
        ...prevMeta,
        eventCount: maxSeq,
        manifestBlobs: updatedBlobs,
        commandRing: nextCommandRing,
        outboxRing: nextOutboxRing,
        updatedAtIso: nextSnapshot.updatedAtIso,
      };

      const sideEffects: Promise<unknown>[] = [
        this.driver.set(metaKey(campaignId), updatedMeta),
        this.upsertCampaignIndexEntry({
          campaignId,
          name: nextSnapshot.name,
          projectKey: nextSnapshot.projectKey,
          isExample: nextSnapshot.isExample,
          presetId: nextSnapshot.presetId,
          createdByAccountId: updatedMeta.createdByAccountId,
          updatedAtIso: nextSnapshot.updatedAtIso,
        }),
        this.syncIssueBindingsForCampaign(nextSnapshot),
        ...evictedCommandIds.map((cid) =>
          this.driver.deleteEntity(ENTITY_COMMAND, commandEntityKey(campaignId, cid)).catch(() => undefined),
        ),
        ...evictedOutboxIds.map((oid) =>
          this.driver.deleteEntity(ENTITY_OUTBOX, outboxEntityKey(campaignId, oid)).catch(() => undefined),
        ),
      ];

      await Promise.all(sideEffects);

      if (jqlProjection) {
        await this.syncJqlProjectionForCampaign(campaignId, jqlProjection);
      }

      return { head: nextHead, snapshot: nextSnapshot, meta: updatedMeta };
    } catch (err) {
      // GC any speculative blobs written before CAS failed
      await Promise.all(
        Array.from(newlyWrittenBlobs.entries()).map(([hash, chunkCount]) =>
          this.deleteManifestBlob(campaignId, hash, chunkCount).catch(() => undefined),
        ),
      );
      if (isTransactionConflictError(err)) {
        throw new RightsServiceError(
          'STALE_SNAPSHOT',
          `Campaign "${campaignId}" was modified concurrently (expected stamp ${expectedStamp}). Reload and retry.`,
        );
      }
      throw err;
    }
  }

  /**
   * Appends a single audit event without mutating the snapshot graph (e.g.
   * DRAFT_STAGED, DRAFT_DISMISSED, DRIFT_DETECTED, RIDER_AUDITED) while still
   * advancing rw-head.stamp and rw-head.eventHash under optimistic CAS.
   */
  async appendAuditEventAtomically(input: AppendEventInput): Promise<RwHeadEntity> {
    const {
      campaignId,
      expectedStamp,
      event,
      command,
      stagedDraft,
      driftAlert,
      outboxItems = [],
    } = input;
    const loaded = await this.loadCampaign(campaignId);
    if (!loaded) {
      throw new RightsServiceError('NOT_FOUND', `Campaign "${campaignId}" not found.`);
    }

    const prevEventCount =
      typeof loaded.head.eventCount === 'number'
        ? loaded.head.eventCount
        : loaded.meta.eventCount;
    const nextStamp = generateStamp();
    const nextHead: RwHeadEntity = {
      ...loaded.head,
      stamp: nextStamp,
      eventCount: Math.max(prevEventCount, event.sequence),
      eventHash: event.eventHash,
    };

    let exactSnapshotHash: string | undefined;
    const newlyWrittenBlobs = new Map<string, number>();
    if (event.snapshotAfter) {
      const evtBlob = await this.writeManifestBlob(campaignId, event.snapshotAfter);
      exactSnapshotHash = evtBlob.hash;
      if (!Object.hasOwn(loaded.meta.manifestBlobs, evtBlob.hash)) {
        newlyWrittenBlobs.set(evtBlob.hash, evtBlob.chunkCount);
      }
    }

    const eventEntity: RwEventEntity = {
      stamp: nextStamp,
      sequence: event.sequence,
      previousHash: event.previousHash,
      eventHash: event.eventHash,
      body: {
        sequence: event.sequence,
        timestampIso: event.timestampIso,
        actorAccountId: event.actorAccountId,
        actorDisplayName: event.actorDisplayName,
        actionType: event.actionType,
        summary: event.summary,
        snapshotRevision: event.snapshotRevision,
        previousHash: event.previousHash,
        eventHash: event.eventHash,
        deltas: event.deltas,
        ...(exactSnapshotHash
          ? { snapshotManifestHash: exactSnapshotHash }
          : { replayFallbackManifestHash: loaded.head.manifestHash }),
      },
    };

    const txSets: TransactionSetOp[] = [
      {
        key: headEntityKey(campaignId),
        value: nextHead,
        entityName: ENTITY_HEAD,
        condition: { field: 'stamp', op: 'equalTo', value: expectedStamp },
      },
      {
        key: eventEntityKey(campaignId, event.sequence),
        value: eventEntity,
        entityName: ENTITY_EVENT,
        condition: { field: 'stamp', op: 'notExists' },
      },
      ...outboxItems.map((item) => ({
        key: outboxEntityKey(campaignId, item.payload.outboxId),
        value: item,
        entityName: ENTITY_OUTBOX,
      })),
    ];

    if (command) {
      const cmdEntity: RwCommandEntity = {
        stamp: nextStamp,
        requestHash: command.requestHash,
        result: command.resultSummary,
      };
      txSets.push({
        key: commandEntityKey(campaignId, command.commandId),
        value: cmdEntity,
        entityName: ENTITY_COMMAND,
        condition: { field: 'stamp', op: 'notExists' },
      });
    }

    if (stagedDraft) {
      const existingDrafts = await this.listDraftRecords(campaignId);
      const filteredDrafts = existingDrafts.filter(
        (r) => r.draft.draftId !== stagedDraft.draft.draftId,
      );
      filteredDrafts.unshift(stagedDraft);
      const nextDraftsDoc: CampaignDraftsDoc = {
        drafts: filteredDrafts.slice(0, MAX_DRAFTS),
        updatedAtIso: stagedDraft.draft.stagedAtIso,
      };
      txSets.push({
        key: draftsKey(campaignId),
        value: nextDraftsDoc,
      });
    }

    try {
      await this.driver.transact({ sets: txSets });
    } catch (err) {
      await Promise.all(
        Array.from(newlyWrittenBlobs.entries()).map(([hash, chunkCount]) =>
          this.deleteManifestBlob(campaignId, hash, chunkCount).catch(() => undefined),
        ),
      );
      if (isTransactionConflictError(err)) {
        throw new RightsServiceError(
          'STALE_SNAPSHOT',
          `Campaign "${campaignId}" changed while appending audit event #${event.sequence}.`,
        );
      }
      throw err;
    }

    const nextBlobs = { ...loaded.meta.manifestBlobs };
    for (const [hash, chunkCount] of newlyWrittenBlobs.entries()) {
      nextBlobs[hash] = chunkCount;
    }

    const nextCommandRing = [...loaded.meta.commandRing];
    const evictedCommandIds: string[] = [];
    if (command && !nextCommandRing.includes(command.commandId)) {
      nextCommandRing.push(command.commandId);
      while (nextCommandRing.length > MAX_COMMAND_RING) {
        const oldest = nextCommandRing.shift();
        if (oldest) evictedCommandIds.push(oldest);
      }
    }

    const nextOutboxRing = [...loaded.meta.outboxRing];
    const evictedOutboxIds: string[] = [];
    for (const item of outboxItems) {
      const id = item.payload.outboxId;
      if (!nextOutboxRing.includes(id)) {
        nextOutboxRing.push(id);
        while (nextOutboxRing.length > MAX_OUTBOX_RING) {
          const oldest = nextOutboxRing.shift();
          if (oldest) evictedOutboxIds.push(oldest);
        }
      }
    }

    const updatedMeta: CampaignMeta = {
      ...loaded.meta,
      eventCount: Math.max(loaded.meta.eventCount, event.sequence),
      manifestBlobs: nextBlobs,
      commandRing: nextCommandRing,
      outboxRing: nextOutboxRing,
      updatedAtIso: event.timestampIso,
    };

    const sideEffects: Promise<unknown>[] = [
      this.driver.set(metaKey(campaignId), updatedMeta),
      ...evictedCommandIds.map((cid) =>
        this.driver.deleteEntity(ENTITY_COMMAND, commandEntityKey(campaignId, cid)).catch(() => undefined),
      ),
      ...evictedOutboxIds.map((oid) =>
        this.driver.deleteEntity(ENTITY_OUTBOX, outboxEntityKey(campaignId, oid)).catch(() => undefined),
      ),
    ];
    if (driftAlert) {
      sideEffects.push(this.recordDriftAlert(campaignId, driftAlert));
    }
    await Promise.all(sideEffects);

    return nextHead;
  }

  // ---- Audit Ledger & Replay Frame Hydration ------------------------------

  async listAuditEvents(
    campaignId: Id,
    options?: { hydrateSnapshots?: boolean; maxEvents?: number },
  ): Promise<AuditEventRecord[]> {
    const [head, meta] = await Promise.all([
      this.getHead(campaignId),
      this.getMeta(campaignId),
    ]);
    const total = Math.max(head?.eventCount ?? 0, meta?.eventCount ?? 0);
    if (total === 0) return [];

    const startSeq =
      options?.maxEvents && options.maxEvents > 0
        ? Math.max(1, total - options.maxEvents + 1)
        : 1;

    const seqs: number[] = [];
    for (let s = startSeq; s <= total; s += 1) {
      seqs.push(s);
    }

    const records = await Promise.all(
      seqs.map((s) => this.driver.getEntity<RwEventEntity>(ENTITY_EVENT, eventEntityKey(campaignId, s))),
    );

    const events: AuditEventRecord[] = [];
    for (const rec of records) {
      if (!rec?.body) continue;
      const {
        snapshotManifestHash,
        replayFallbackManifestHash: _ignoredFallback,
        ...baseEvent
      } = rec.body;
      let snapshotAfter: CampaignSnapshot | undefined;
      if (options?.hydrateSnapshots && snapshotManifestHash) {
        snapshotAfter = await this.loadSnapshotByManifestHash(campaignId, snapshotManifestHash);
      }
      events.push({
        ...baseEvent,
        ...(snapshotAfter ? { snapshotAfter } : {}),
      });
    }
    return events.sort((a, b) => a.sequence - b.sequence);
  }

  async getAuditEventWithSnapshot(
    campaignId: Id,
    sequence: number,
  ): Promise<{ event: AuditEventRecord; snapshot: CampaignSnapshot } | undefined> {
    const rec = await this.driver.getEntity<RwEventEntity>(
      ENTITY_EVENT,
      eventEntityKey(campaignId, sequence),
    );
    if (!rec?.body) return undefined;
    const {
      snapshotManifestHash,
      replayFallbackManifestHash,
      ...baseEvent
    } = rec.body;
    const targetHash = snapshotManifestHash ?? replayFallbackManifestHash;
    const snapshot = targetHash
      ? await this.loadSnapshotByManifestHash(campaignId, targetHash)
      : undefined;
    if (!snapshot) return undefined;
    return {
      event: {
        ...baseEvent,
        ...(snapshotManifestHash ? { snapshotAfter: snapshot } : {}),
      },
      snapshot,
    };
  }

  // ---- Staged Remediation Drafts (Topology/Manifest Pinned) ---------------

  async listDraftRecords(campaignId: Id): Promise<StoredDraftRecord[]> {
    const doc = await this.driver.get<CampaignDraftsDoc>(draftsKey(campaignId));
    return doc?.drafts ?? [];
  }

  async listStagedDrafts(campaignId: Id): Promise<StagedRemediationDraft[]> {
    const records = await this.listDraftRecords(campaignId);
    return records.map((r) => r.draft);
  }

  async saveStagedDraft(
    campaignId: Id,
    record: StoredDraftRecord,
  ): Promise<StagedRemediationDraft> {
    const existing = await this.listDraftRecords(campaignId);
    const filtered = existing.filter((r) => r.draft.draftId !== record.draft.draftId);
    filtered.unshift(record);
    const trimmed = filtered.slice(0, MAX_DRAFTS);
    await this.driver.set<CampaignDraftsDoc>(draftsKey(campaignId), {
      drafts: trimmed,
      updatedAtIso: record.draft.stagedAtIso,
    });
    return record.draft;
  }

  async updateStagedDraft(
    campaignId: Id,
    draftId: Id,
    updater: (record: StoredDraftRecord) => StoredDraftRecord,
  ): Promise<StoredDraftRecord | undefined> {
    const existing = await this.listDraftRecords(campaignId);
    let updated: StoredDraftRecord | undefined;
    const next = existing.map((rec) => {
      if (rec.draft.draftId !== draftId) return rec;
      updated = updater(rec);
      return updated;
    });
    if (!updated) return undefined;
    await this.driver.set<CampaignDraftsDoc>(draftsKey(campaignId), {
      drafts: next,
      updatedAtIso: new Date().toISOString(),
    });
    return updated;
  }

  // ---- Drift Alerts -------------------------------------------------------

  async listDriftAlerts(campaignId: Id): Promise<DriftAlertSummary[]> {
    const doc = await this.driver.get<CampaignDriftsDoc>(driftsKey(campaignId));
    return doc?.alerts ?? [];
  }

  async recordDriftAlert(campaignId: Id, alert: DriftAlertSummary): Promise<void> {
    const existing = await this.listDriftAlerts(campaignId);
    const next = [alert, ...existing].slice(0, MAX_DRIFTS);
    await this.driver.set<CampaignDriftsDoc>(driftsKey(campaignId), {
      alerts: next,
      updatedAtIso: alert.detectedAtIso,
    });
  }

  async hasDuplicateDriftAlert(
    campaignId: Id,
    candidate: {
      issueKey: string;
      driftKind: DriftAlertSummary['driftKind'];
      jiraDueDate?: string | null;
      jiraStatusName?: string;
    },
  ): Promise<boolean> {
    const existing = await this.listDriftAlerts(campaignId);
    return existing.some(
      (a) =>
        a.issueKey === candidate.issueKey &&
        a.driftKind === candidate.driftKind &&
        (a.jiraDueDate ?? null) === (candidate.jiraDueDate ?? null) &&
        (a.jiraStatusName ?? '') === (candidate.jiraStatusName ?? ''),
    );
  }

  // ---- Outbox Inspection & Status Updates ---------------------------------

  async listOutboxItems(campaignId: Id): Promise<RwOutboxEntity[]> {
    const meta = await this.getMeta(campaignId);
    if (!meta || meta.outboxRing.length === 0) return [];
    const items = await Promise.all(
      meta.outboxRing.map((oid) =>
        this.driver.getEntity<RwOutboxEntity>(ENTITY_OUTBOX, outboxEntityKey(campaignId, oid)),
      ),
    );
    return items.filter((i): i is RwOutboxEntity => Boolean(i));
  }

  async countFailedOutbox(campaignId: Id): Promise<number> {
    const items = await this.listOutboxItems(campaignId);
    return items.filter((i) => i.status === 'FAILED').length;
  }

  async updateOutboxStatus(
    campaignId: Id,
    outboxId: Id,
    status: RwOutboxEntity['status'],
    lastError?: string,
  ): Promise<void> {
    const key = outboxEntityKey(campaignId, outboxId);
    const existing = await this.driver.getEntity<RwOutboxEntity>(ENTITY_OUTBOX, key);
    if (!existing) return;
    const updated: RwOutboxEntity = {
      ...existing,
      status,
      payload: {
        ...existing.payload,
        updatedAtIso: new Date().toISOString(),
        attempts: existing.payload.attempts + 1,
        ...(lastError ? { lastError } : {}),
      },
    };
    await this.driver.setEntity(ENTITY_OUTBOX, key, updated);
  }

  // ---- Issue Bindings & Global JQL Indexes --------------------------------

  async lookupIssueBinding(issueKey: string): Promise<IssueBindingEntry | undefined> {
    if (!issueKey || typeof issueKey !== 'string') return undefined;
    const doc = await this.driver.get<IssueBindingsDoc>(KEY_INDEX_ISSUE_BINDINGS);
    if (!doc?.byIssueKey || typeof doc.byIssueKey !== 'object') return undefined;
    return Object.hasOwn(doc.byIssueKey, issueKey) ? doc.byIssueKey[issueKey] : undefined;
  }

  async syncIssueBindingsForCampaign(snapshot: CampaignSnapshot): Promise<void> {
    const doc = (await this.driver.get<IssueBindingsDoc>(KEY_INDEX_ISSUE_BINDINGS)) ?? {
      byIssueKey: {},
      updatedAtIso: snapshot.updatedAtIso,
    };
    const nextByIssueKey: Record<string, IssueBindingEntry> = {};
    for (const [key, entry] of Object.entries(doc.byIssueKey)) {
      if (entry.campaignId !== snapshot.campaignId) {
        nextByIssueKey[key] = entry;
      }
    }
    for (const launch of snapshot.launches) {
      if (launch.jiraIssueKey) {
        nextByIssueKey[launch.jiraIssueKey] = {
          campaignId: snapshot.campaignId,
          launchId: launch.id,
          ...(launch.jiraIssueId ? { issueId: launch.jiraIssueId } : {}),
          issueKey: launch.jiraIssueKey,
        };
      }
    }
    await this.driver.set<IssueBindingsDoc>(KEY_INDEX_ISSUE_BINDINGS, {
      byIssueKey: nextByIssueKey,
      updatedAtIso: new Date().toISOString(),
    });
  }

  async syncJqlProjectionForCampaign(
    campaignId: Id,
    projection: Omit<CampaignJqlProjection, 'campaignId' | 'updatedAtIso'>,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const doc: CampaignJqlProjection = {
      campaignId,
      blockedIssueKeys: Array.from(new Set(projection.blockedIssueKeys)).sort(),
      byAssetId: projection.byAssetId,
      updatedAtIso: nowIso,
    };
    await this.driver.set(campaignJqlKey(campaignId), doc);
    await this.rebuildGlobalJqlIndexes();
  }

  async rebuildGlobalJqlIndexes(): Promise<void> {
    const campaigns = await this.listCampaignIndex();
    const projections = await Promise.all(
      campaigns.map((c) => this.driver.get<CampaignJqlProjection>(campaignJqlKey(c.campaignId))),
    );

    const blockedSet = new Set<string>();
    const byAsset = new Map<string, Set<string>>();

    for (const proj of projections) {
      if (!proj) continue;
      for (const key of proj.blockedIssueKeys) {
        blockedSet.add(key);
      }
      for (const [assetId, issueKeys] of Object.entries(proj.byAssetId)) {
        let set = byAsset.get(assetId);
        if (!set) {
          set = new Set<string>();
          byAsset.set(assetId, set);
        }
        for (const k of issueKeys) {
          set.add(k);
        }
      }
    }

    const byAssetObj: Record<string, string[]> = {};
    for (const [assetId, set] of byAsset.entries()) {
      byAssetObj[assetId] = Array.from(set).sort();
    }

    const nowIso = new Date().toISOString();
    await Promise.all([
      this.driver.set<GlobalJqlBlockedDoc>(KEY_INDEX_JQL_BLOCKED, {
        issueKeys: Array.from(blockedSet).sort(),
        updatedAtIso: nowIso,
      }),
      this.driver.set<GlobalJqlAssetsDoc>(KEY_INDEX_JQL_ASSETS, {
        byAssetId: byAssetObj,
        updatedAtIso: nowIso,
      }),
    ]);
  }

  async getBlockedIssueKeysForJql(): Promise<string[]> {
    const doc = await this.driver.get<GlobalJqlBlockedDoc>(KEY_INDEX_JQL_BLOCKED);
    return Array.isArray(doc?.issueKeys) ? doc.issueKeys : [];
  }

  async getIssueKeysUsingAssetForJql(assetId: string): Promise<string[]> {
    if (!assetId || typeof assetId !== 'string') return [];
    const doc = await this.driver.get<GlobalJqlAssetsDoc>(KEY_INDEX_JQL_ASSETS);
    if (!doc?.byAssetId || typeof doc.byAssetId !== 'object') return [];
    if (!Object.hasOwn(doc.byAssetId, assetId)) return [];
    const keys = doc.byAssetId[assetId];
    return Array.isArray(keys) ? keys : [];
  }

  // ---- Full KVS & Custom Entity Garbage Collection ------------------------

  async deleteCampaignData(campaignId: Id): Promise<DeleteCampaignGcReport> {
    const [head, meta] = await Promise.all([
      this.getHead(campaignId),
      this.getMeta(campaignId),
    ]);

    const manifestEntries = new Map<string, number>();
    if (head?.manifestHash) {
      manifestEntries.set(head.manifestHash, 0);
    }
    if (meta?.manifestBlobs) {
      for (const [hash, chunkCount] of Object.entries(meta.manifestBlobs)) {
        manifestEntries.set(hash, chunkCount);
      }
    }

    // 1. Delete all content-addressed manifest blobs & chunks
    let deletedManifestChunks = 0;
    await Promise.all(
      Array.from(manifestEntries.entries()).map(async ([hash, chunkCount]) => {
        const res = await this.deleteManifestBlob(campaignId, hash, chunkCount);
        deletedManifestChunks += res.chunksDeleted;
      }),
    );

    // 2. Delete all rw-event entities
    const eventCount = Math.max(head?.eventCount ?? 0, meta?.eventCount ?? 0);
    const eventDeletes: Promise<void>[] = [];
    for (let s = 1; s <= eventCount; s += 1) {
      eventDeletes.push(this.driver.deleteEntity(ENTITY_EVENT, eventEntityKey(campaignId, s)));
    }

    // 3. Delete all rw-command entities in ring
    const commandIds = meta?.commandRing ?? [];
    const commandDeletes = commandIds.map((cid) =>
      this.driver.deleteEntity(ENTITY_COMMAND, commandEntityKey(campaignId, cid)),
    );

    // 4. Delete all rw-outbox entities in ring
    const outboxIds = meta?.outboxRing ?? [];
    const outboxDeletes = outboxIds.map((oid) =>
      this.driver.deleteEntity(ENTITY_OUTBOX, outboxEntityKey(campaignId, oid)),
    );

    // 5. Delete rw-head & per-campaign KVS docs
    await Promise.all([
      this.driver.deleteEntity(ENTITY_HEAD, headEntityKey(campaignId)),
      ...eventDeletes,
      ...commandDeletes,
      ...outboxDeletes,
      this.driver.delete(metaKey(campaignId)),
      this.driver.delete(draftsKey(campaignId)),
      this.driver.delete(driftsKey(campaignId)),
      this.driver.delete(campaignJqlKey(campaignId)),
    ]);

    // 6. Remove from campaign index & issue bindings, then rebuild global JQL indexes
    await this.removeCampaignFromIndexes(campaignId);
    await this.rebuildGlobalJqlIndexes();

    return {
      campaignId,
      deletedManifestBlobs: manifestEntries.size,
      deletedManifestChunks,
      deletedEvents: eventCount,
      deletedCommands: commandIds.length,
      deletedOutbox: outboxIds.length,
    };
  }

  // ---- Internal Index Maintenance -----------------------------------------

  private async upsertCampaignIndexEntry(entry: CampaignIndexEntry): Promise<void> {
    const existing = await this.listCampaignIndex();
    const filtered = existing.filter((c) => c.campaignId !== entry.campaignId);
    filtered.push(entry);
    filtered.sort((a, b) => a.campaignId.localeCompare(b.campaignId));
    await this.driver.set<CampaignIndexDoc>(KEY_INDEX_CAMPAIGNS, {
      campaigns: filtered,
      updatedAtIso: entry.updatedAtIso,
    });
  }

  private async removeCampaignFromIndexes(campaignId: Id): Promise<void> {
    const [campaigns, bindings] = await Promise.all([
      this.listCampaignIndex(),
      this.driver.get<IssueBindingsDoc>(KEY_INDEX_ISSUE_BINDINGS),
    ]);

    const nextCampaigns = campaigns.filter((c) => c.campaignId !== campaignId);
    const nowIso = new Date().toISOString();

    const nextBindings: Record<string, IssueBindingEntry> = {};
    for (const [key, entry] of Object.entries(bindings?.byIssueKey ?? {})) {
      if (entry.campaignId !== campaignId) {
        nextBindings[key] = entry;
      }
    }

    await Promise.all([
      this.driver.set<CampaignIndexDoc>(KEY_INDEX_CAMPAIGNS, {
        campaigns: nextCampaigns,
        updatedAtIso: nowIso,
      }),
      this.driver.set<IssueBindingsDoc>(KEY_INDEX_ISSUE_BINDINGS, {
        byIssueKey: nextBindings,
        updatedAtIso: nowIso,
      }),
    ]);
  }
}
