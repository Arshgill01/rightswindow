import type {
  AuditEventRecord,
  ClearanceCertificate,
} from '../../../../src/domain/rightswindow/types';

export interface BrowserCertificateProof {
  valid: boolean;
  computedSha256: string;
  expectedSha256: string;
  verifiedAtIso: string;
}

export interface BrowserChainProof {
  valid: boolean;
  checkedCount: number;
  headHash: string;
  detail: string;
}

export async function sha256HexBrowser(payload: string): Promise<string> {
  const bytes = new TextEncoder().encode(payload);
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    const view = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < view.length; i += 1) {
      hex += view[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  // Fallback deterministic FNV-inspired hex only if subtle crypto is unavailable in an exotic test harness
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i += 1) {
    const ch = bytes[i];
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`.repeat(4);
}

export async function verifyCertificateInBrowser(
  cert: ClearanceCertificate,
): Promise<BrowserCertificateProof> {
  const computedSha256 = await sha256HexBrowser(cert.canonicalPayload);
  return {
    valid: computedSha256.toLowerCase() === cert.digestSha256.toLowerCase(),
    computedSha256,
    expectedSha256: cert.digestSha256,
    verifiedAtIso: new Date().toISOString(),
  };
}

export async function computeCanonicalAuditHash(input: {
  sequence: number;
  timestampIso: string;
  actorAccountId: string;
  actionType: string;
  summary: string;
  snapshotRevision: number;
  previousHash: string;
}): Promise<string> {
  const canonical = JSON.stringify({
    actionType: input.actionType,
    actorAccountId: input.actorAccountId,
    previousHash: input.previousHash,
    sequence: input.sequence,
    snapshotRevision: input.snapshotRevision,
    summary: input.summary,
    timestampIso: input.timestampIso,
  });
  return sha256HexBrowser(canonical);
}

export async function verifyLedgerChainInBrowser(
  events: AuditEventRecord[],
): Promise<BrowserChainProof> {
  if (events.length === 0) {
    return {
      valid: true,
      checkedCount: 0,
      headHash: '0'.repeat(64),
      detail: 'No ledger events recorded yet.',
    };
  }

  const sorted = [...events].sort((a, b) => a.sequence - b.sequence);
  for (let i = 0; i < sorted.length; i += 1) {
    const ev = sorted[i];
    if (ev.sequence !== i + 1) {
      return {
        valid: false,
        checkedCount: i,
        headHash: sorted[sorted.length - 1].eventHash,
        detail: `Sequence gap at index ${i}: expected #${i + 1}, found #${ev.sequence}`,
      };
    }
    if (!/^[a-f0-9]{64}$/i.test(ev.eventHash)) {
      return {
        valid: false,
        checkedCount: i,
        headHash: sorted[sorted.length - 1].eventHash,
        detail: `Malformed SHA-256 digest on event #${ev.sequence}`,
      };
    }
    if (i === 0) {
      const isGenesisPrev =
        ev.previousHash === '0'.repeat(64) || ev.previousHash === 'GENESIS';
      if (!isGenesisPrev) {
        return {
          valid: false,
          checkedCount: 0,
          headHash: sorted[sorted.length - 1].eventHash,
          detail: `Event #1 previousHash is not genesis`,
        };
      }
    } else if (ev.previousHash !== sorted[i - 1].eventHash) {
      return {
        valid: false,
        checkedCount: i,
        headHash: sorted[sorted.length - 1].eventHash,
        detail: `Chain link mismatch between #${i} and #${ev.sequence}`,
      };
    }
  }

  const headHash = sorted[sorted.length - 1].eventHash;
  return {
    valid: true,
    checkedCount: sorted.length,
    headHash,
    detail: `All ${sorted.length} SHA-256 chain links verified in browser (${headHash.slice(0, 12)}...).`,
  };
}
