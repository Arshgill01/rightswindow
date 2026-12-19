import type {
  EntityCondition,
  RightsEntityName,
  RightsKvsDriver,
  TransactionCheckOp,
  TransactionDeleteOp,
  TransactionSetOp,
} from '../../../src/storage/rightsStore';

function deepClone<T>(val: T): T {
  return val === undefined ? val : (JSON.parse(JSON.stringify(val)) as T);
}

/**
 * Test-only in-memory Forge KVS + Custom Entities driver with atomic CAS
 * transaction precondition checking. Lives STRICTLY under app/tests/ so it is
 * NEVER bundled into app/src/index.ts.
 */
export class InMemoryKvsDriver implements RightsKvsDriver {
  readonly kv = new Map<string, unknown>();
  readonly entities: Record<RightsEntityName, Map<string, unknown>> = {
    'rw-head': new Map(),
    'rw-event': new Map(),
    'rw-command': new Map(),
    'rw-outbox': new Map(),
  };

  getReadCount = 0;
  setWriteCount = 0;

  async get<T>(key: string): Promise<T | undefined> {
    this.getReadCount += 1;
    const val = this.kv.get(key);
    return val === undefined ? undefined : deepClone(val as T);
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.setWriteCount += 1;
    // Enforce Forge 240 KiB per-value limit in tests so oversized writes fail fast!
    const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    if (bytes > 240 * 1024) {
      throw new Error(`Forge KVS value limit exceeded for key "${key}": ${bytes} bytes > 240 KiB`);
    }
    this.kv.set(key, deepClone(value));
  }

  async delete(key: string): Promise<void> {
    this.kv.delete(key);
  }

  async getEntity<T>(entityName: RightsEntityName, key: string): Promise<T | undefined> {
    this.getReadCount += 1;
    const val = this.entities[entityName].get(key);
    return val === undefined ? undefined : deepClone(val as T);
  }

  async setEntity<T>(entityName: RightsEntityName, key: string, value: T): Promise<void> {
    this.setWriteCount += 1;
    const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    if (bytes > 240 * 1024) {
      throw new Error(
        `Forge Custom Entity value limit exceeded for ${entityName}:${key}: ${bytes} bytes > 240 KiB`,
      );
    }
    this.entities[entityName].set(key, deepClone(value));
  }

  async deleteEntity(entityName: RightsEntityName, key: string): Promise<void> {
    this.entities[entityName].delete(key);
  }

  private checkCondition(
    entityName: RightsEntityName,
    key: string,
    condition: EntityCondition,
  ): boolean {
    const existing = this.entities[entityName].get(key) as Record<string, unknown> | undefined;
    if (condition.op === 'notExists') {
      return existing === undefined || existing[condition.field] === undefined;
    }
    return existing !== undefined && existing[condition.field] === condition.value;
  }

  async transact(ops: {
    sets?: TransactionSetOp[];
    deletes?: TransactionDeleteOp[];
    checks?: TransactionCheckOp[];
  }): Promise<void> {
    const totalOps =
      (ops.sets?.length ?? 0) + (ops.deletes?.length ?? 0) + (ops.checks?.length ?? 0);
    if (totalOps > 25) {
      throw new Error(`Forge KVS transaction limit exceeded: ${totalOps} > 25 operations`);
    }

    // Phase 1: Validate all preconditions atomically before any mutation
    for (const c of ops.checks ?? []) {
      if (!this.checkCondition(c.entityName, c.key, c.condition)) {
        const err = new Error(`Transaction condition check failed on ${c.entityName}:${c.key}`) as Error & {
          code: string;
          responseDetails: { status: number };
        };
        err.code = 'TRANSACTION_CONFLICT';
        err.responseDetails = { status: 409 };
        throw err;
      }
    }
    for (const s of ops.sets ?? []) {
      if (s.entityName && s.condition) {
        if (!this.checkCondition(s.entityName, s.key, s.condition)) {
          const err = new Error(`Transaction set condition failed on ${s.entityName}:${s.key}`) as Error & {
            code: string;
            responseDetails: { status: number };
          };
          err.code = 'TRANSACTION_CONFLICT';
          err.responseDetails = { status: 409 };
          throw err;
        }
      }
    }
    for (const d of ops.deletes ?? []) {
      if (d.entityName && d.condition) {
        if (!this.checkCondition(d.entityName, d.key, d.condition)) {
          const err = new Error(`Transaction delete condition failed on ${d.entityName}:${d.key}`) as Error & {
            code: string;
            responseDetails: { status: number };
          };
          err.code = 'TRANSACTION_CONFLICT';
          err.responseDetails = { status: 409 };
          throw err;
        }
      }
    }

    // Phase 2: Apply all mutations atomically
    for (const s of ops.sets ?? []) {
      const bytes = Buffer.byteLength(JSON.stringify(s.value), 'utf8');
      if (bytes > 240 * 1024) {
        throw new Error(`Forge KVS value limit exceeded for key "${s.key}": ${bytes} bytes`);
      }
      if (s.entityName) {
        this.entities[s.entityName].set(s.key, deepClone(s.value));
      } else {
        this.kv.set(s.key, deepClone(s.value));
      }
    }
    for (const d of ops.deletes ?? []) {
      if (d.entityName) {
        this.entities[d.entityName].delete(d.key);
      } else {
        this.kv.delete(d.key);
      }
    }
  }

  // ---- Test Inspection Helpers --------------------------------------------

  listKvKeys(prefix?: string): string[] {
    const keys = Array.from(this.kv.keys()).sort();
    return prefix ? keys.filter((k) => k.startsWith(prefix)) : keys;
  }

  listEntityKeys(entityName: RightsEntityName): string[] {
    return Array.from(this.entities[entityName].keys()).sort();
  }

  resetMetrics(): void {
    this.getReadCount = 0;
    this.setWriteCount = 0;
  }
}
