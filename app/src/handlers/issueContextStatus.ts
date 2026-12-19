import type { ClearanceState } from '../domain/rightswindow/types';
import { isNeedsAuthenticationError } from '../services/authErrors';
import {
  type ClearanceIssuePropertyPayload,
  JiraAdapter,
} from '../services/jiraAdapter';

export type LozengeAppearance = 'removed' | 'moved' | 'inprogress' | 'success' | 'default';

export type ContextStatusLabel =
  | 'RIGHTS BLOCKED'
  | 'EXCLUSIVITY CLASH'
  | 'EXPIRING SOON'
  | 'UNVERIFIED'
  | 'CLEARED';

export interface IssueContextDynamicStatus {
  status: {
    type: 'lozenge';
    value: {
      label: ContextStatusLabel;
      type: LozengeAppearance;
    };
  };
}

const EXPIRING_SOON_WINDOW_MS = 5 * 24 * 60 * 60 * 1000;

function isTruthyFlag(value: unknown): boolean {
  return value === true || value === 'true';
}

/**
 * Strict 5-tier dynamic lozenge priority for `jira:issueContext`:
 *   1. RIGHTS BLOCKED      (expired, revoked, territory/channel block, live clock past expiry)
 *   2. EXCLUSIVITY CLASH   (competitor exclusivity intersection)
 *   3. EXPIRING SOON       (cleared with <= 5 days headroom)
 *   4. UNVERIFIED          (UNKNOWN_MISSING_RELEASE, missing gate, or unreadable property — fail-closed)
 *   5. CLEARED             (all 4D proofs & releases verified and active)
 */
export function resolveIssueContextLozenge(
  property: Partial<ClearanceIssuePropertyPayload> | null | undefined,
  nowMs: number = Date.now(),
): IssueContextDynamicStatus {
  const make = (label: ContextStatusLabel, type: LozengeAppearance): IssueContextDynamicStatus => ({
    status: {
      type: 'lozenge',
      value: { label, type },
    },
  });

  if (!property || !property.gate) {
    return make('UNVERIFIED', 'inprogress');
  }

  const state = property.clearanceState as ClearanceState | undefined;
  const gate = property.gate;
  const hasExclusivity =
    state === 'BLOCKED_EXCLUSIVITY' ||
    isTruthyFlag(property.hasExclusivityClash) ||
    gate.hasExclusivityClash === true;
  const liveExpired =
    typeof gate.earliestExpiryMs === 'number' &&
    Number.isFinite(gate.earliestExpiryMs) &&
    gate.earliestExpiryMs <= nowMs;

  // Tier 1: RIGHTS BLOCKED
  if (
    state === 'BLOCKED_EXPIRED' ||
    state === 'BLOCKED_TERRITORY' ||
    state === 'BLOCKED_CHANNEL' ||
    state === 'LICENSE_REVOKED' ||
    liveExpired ||
    (gate.launchAllowed === false &&
      state !== 'BLOCKED_EXCLUSIVITY' &&
      state !== 'UNKNOWN_MISSING_RELEASE' &&
      !hasExclusivity)
  ) {
    return make('RIGHTS BLOCKED', 'removed');
  }

  // Tier 2: EXCLUSIVITY CLASH
  if (hasExclusivity) {
    return make('EXCLUSIVITY CLASH', 'removed');
  }

  // Tier 3: EXPIRING SOON
  const liveExpiringSoon =
    gate.launchAllowed === true &&
    typeof gate.earliestExpiryMs === 'number' &&
    Number.isFinite(gate.earliestExpiryMs) &&
    gate.earliestExpiryMs > nowMs &&
    gate.earliestExpiryMs - nowMs <= EXPIRING_SOON_WINDOW_MS;

  if (state === 'EXPIRING_SOON' || (state === 'CLEARED' && liveExpiringSoon)) {
    return make('EXPIRING SOON', 'moved');
  }

  // Tier 4: UNVERIFIED (fail-closed on missing releases or unverified states)
  if (
    state === 'UNKNOWN_MISSING_RELEASE' ||
    gate.launchAllowed !== true ||
    !isTruthyFlag(property.isCleared)
  ) {
    return make('UNVERIFIED', 'inprogress');
  }

  // Tier 5: CLEARED
  return make('CLEARED', 'success');
}

export interface IssueContextTriggerEvent {
  extension?: {
    issue?: { key?: string; id?: string };
  };
  context?: {
    extension?: {
      issue?: { key?: string; id?: string };
    };
  };
  issueKey?: string;
}

export function createIssueContextStatusHandler(
  jira: JiraAdapter = new JiraAdapter(),
  nowProvider: () => number = () => Date.now(),
) {
  return async (event: IssueContextTriggerEvent): Promise<IssueContextDynamicStatus> => {
    const issueKey =
      event?.extension?.issue?.key ??
      event?.context?.extension?.issue?.key ??
      event?.issueKey;

    if (!issueKey) {
      return resolveIssueContextLozenge(null, nowProvider());
    }

    try {
      const prop = await jira.readClearanceProperty(issueKey);
      return resolveIssueContextLozenge(prop, nowProvider());
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      // Fail-closed: never display CLEARED when property read fails or is 403
      return resolveIssueContextLozenge(null, nowProvider());
    }
  };
}
