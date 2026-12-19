import { RightsStore } from '../storage/rightsStore';

export const MAX_JQL_ISSUE_KEYS = 900;

const VALID_ASSET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const VALID_ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{1,19}-\d{1,10}$/;

export interface JqlFunctionEvent {
  clause?: {
    field?: string;
    operator?: string;
    function?: string;
    arguments?: string[];
  };
  arguments?: string[];
  operator?: string;
}

export type JqlFunctionResult = { jql: string } | { error: string };

function normalizeOperator(event: JqlFunctionEvent): 'in' | 'not in' {
  const raw = (event?.clause?.operator ?? event?.operator ?? 'in').trim().toLowerCase();
  return raw === 'not in' ? 'not in' : 'in';
}

function sanitizeAndCapIssueKeys(keys: unknown): string[] {
  if (!Array.isArray(keys)) return [];
  const valid = new Set<string>();
  for (const key of keys) {
    if (typeof key === 'string' && VALID_ISSUE_KEY_RE.test(key)) {
      valid.add(key);
    }
  }
  return Array.from(valid).sort().slice(0, MAX_JQL_ISSUE_KEYS);
}

function formatIssueKeyJql(keys: string[], operator: 'in' | 'not in'): string {
  if (keys.length === 0) {
    // Valid Jira Cloud JQL returning 0 issues for `in`, all issues for `not in`
    return operator === 'not in' ? 'issuekey is not EMPTY' : 'issuekey is EMPTY';
  }
  return `issuekey ${operator} (${keys.join(', ')})`;
}

/**
 * Validates `assetId` strictly against injection patterns (quotes, spaces,
 * JQL keywords/operators, parentheses, newlines, control chars).
 */
export function validateJqlAssetId(raw: unknown): { ok: true; assetId: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'rightsUsingAsset(assetId) requires a string assetId argument.' };
  }
  const trimmed = raw.trim();
  if (!trimmed || !VALID_ASSET_ID_RE.test(trimmed)) {
    return {
      ok: false,
      error:
        'Invalid assetId argument: must be 1-64 alphanumeric characters, hyphens, or underscores (e.g. AUD-12).',
    };
  }
  return { ok: true, assetId: trimmed };
}

export function createJqlRightsBlockedLaunchesHandler(
  store: RightsStore = new RightsStore(),
) {
  return async (event: JqlFunctionEvent = {}): Promise<JqlFunctionResult> => {
    const operator = normalizeOperator(event);
    const rawKeys = await store.getBlockedIssueKeysForJql();
    const safeKeys = sanitizeAndCapIssueKeys(rawKeys);
    return { jql: formatIssueKeyJql(safeKeys, operator) };
  };
}

export function createJqlRightsUsingAssetHandler(
  store: RightsStore = new RightsStore(),
) {
  return async (event: JqlFunctionEvent = {}): Promise<JqlFunctionResult> => {
    const args = event?.clause?.arguments ?? event?.arguments ?? [];
    if (args.length !== 1) {
      return {
        error: 'rightsUsingAsset(assetId) requires exactly 1 assetId argument (e.g. "AUD-12").',
      };
    }

    const validation = validateJqlAssetId(args[0]);
    if (!validation.ok) {
      return { error: validation.error };
    }

    const operator = normalizeOperator(event);
    const rawKeys = await store.getIssueKeysUsingAssetForJql(validation.assetId);
    const safeKeys = sanitizeAndCapIssueKeys(rawKeys);
    return { jql: formatIssueKeyJql(safeKeys, operator) };
  };
}
