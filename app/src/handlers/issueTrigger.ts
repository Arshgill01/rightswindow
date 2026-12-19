import type {
  AuditEventDelta,
  AuditEventRecord,
  CampaignSnapshot,
  ClearanceState,
  DriftAlertSummary,
  Id,
  LaunchClearanceEvaluation,
} from '../domain/rightswindow/types';
import { RightsStore, sha256Hex, canonicalJson } from '../storage/rightsStore';

export interface JiraChangelogItem {
  field?: string;
  fieldId?: string;
  from?: string | null;
  fromString?: string | null;
  to?: string | null;
  toString?: string | null;
}

export interface IssueUpdatedTriggerEvent {
  eventType?: string;
  issue?: {
    id?: string;
    key?: string;
    fields?: {
      summary?: string;
      duedate?: string | null;
      status?: {
        name?: string;
        statusCategory?: { key?: string; name?: string };
      };
    };
  };
  changelog?: {
    items?: JiraChangelogItem[];
  };
  atlassianId?: string;
}

export interface IssueTriggerOutcome {
  ok: true;
  ignored?: boolean;
  reason?:
    | 'MISSING_ISSUE_KEY'
    | 'NO_RELEVANT_CHANGELOG'
    | 'UNBOUND_ISSUE'
    | 'CAMPAIGN_NOT_FOUND'
    | 'NO_DRIFT_DETECTED'
    | 'DUPLICATE_DRIFT';
  driftRecorded?: boolean;
  driftKind?: DriftAlertSummary['driftKind'];
  eventSequence?: number;
}

export interface IssueTriggerDeps {
  store?: RightsStore;
  /**
   * Optional domain evaluation hook (wired to Solver 1 evaluateLaunchClearance
   * in Phase 2). Defaults to conservative fail-closed check when omitted.
   */
  evaluateLaunch?: (snapshot: CampaignSnapshot, launchId: Id) => LaunchClearanceEvaluation;
  /**
   * Optional domain ledger hash builder (wired to domain/rightswindow ledger
   * in Phase 2 so eventHash matches verifyAuditChain byte-for-byte).
   */
  buildNextAuditEvent?: (params: {
    sequence: number;
    previousHash: string;
    timestampIso: string;
    actorAccountId: string;
    actorDisplayName: string;
    actionType: 'DRIFT_DETECTED';
    summary: string;
    snapshotRevision: number;
    deltas: AuditEventDelta[];
  }) => AuditEventRecord;
}

const LIVE_STATUS_RE = /\b(done|live|launch|launched|publish|published|approv|approved|complete|completed|shipped)\b/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function extractRelevantChangelogChanges(items: JiraChangelogItem[]): {
  dueDateChanged: boolean;
  dueDateFrom: string | null;
  dueDateTo: string | null;
  statusChanged: boolean;
  statusFrom: string;
  statusTo: string;
} {
  let dueDateChanged = false;
  let dueDateFrom: string | null = null;
  let dueDateTo: string | null = null;
  let statusChanged = false;
  let statusFrom = '';
  let statusTo = '';

  for (const item of items) {
    const fieldName = (item.fieldId ?? item.field ?? '').toLowerCase();
    const fromVal = (item.fromString ?? item.from ?? '').trim();
    const toVal = (item.toString ?? item.to ?? '').trim();

    // Ignore no-op changelog entries where before === after
    if (fromVal === toVal) continue;

    if (fieldName === 'duedate') {
      dueDateChanged = true;
      dueDateFrom = fromVal || null;
      dueDateTo = toVal ? toVal.slice(0, 10) : null;
    } else if (fieldName === 'status') {
      statusChanged = true;
      statusFrom = fromVal;
      statusTo = toVal;
    }
  }

  return {
    dueDateChanged,
    dueDateFrom,
    dueDateTo,
    statusChanged,
    statusFrom,
    statusTo,
  };
}

function defaultBuildAuditEvent(params: {
  sequence: number;
  previousHash: string;
  timestampIso: string;
  actorAccountId: string;
  actorDisplayName: string;
  actionType: 'DRIFT_DETECTED';
  summary: string;
  snapshotRevision: number;
  deltas: AuditEventDelta[];
}): AuditEventRecord {
  const eventHash = sha256Hex(
    canonicalJson({
      sequence: params.sequence,
      timestampIso: params.timestampIso,
      actorAccountId: params.actorAccountId,
      actorDisplayName: params.actorDisplayName,
      actionType: params.actionType,
      summary: params.summary,
      snapshotRevision: params.snapshotRevision,
      previousHash: params.previousHash,
      deltas: params.deltas,
    }),
  );
  return {
    ...params,
    eventHash,
  };
}

/**
 * Fast-exit `avi:jira:updated:issue` drift alarm trigger:
 *   1. Inspects `event.changelog.items` FIRST — exits immediately with 0 KVS
 *      reads and 0 Jira calls unless `duedate` or `status` actually changed.
 *   2. Checks binding index — exits immediately for unbound issues.
 *   3. Detects real `DUE_DATE_SLIP` or `STATUS_UNVERIFIED_TRANSITION` drift.
 *   4. Deduplicates against active drift alerts so zero duplicate drift spam
 *      ever enters the SHA-256 ledger.
 */
export function createIssueUpdatedTriggerHandler(deps: IssueTriggerDeps = {}) {
  const store = deps.store ?? new RightsStore();
  const buildEvent = deps.buildNextAuditEvent ?? defaultBuildAuditEvent;

  return async (event: IssueUpdatedTriggerEvent): Promise<IssueTriggerOutcome> => {
    const issueKey = event?.issue?.key?.trim();
    if (!issueKey) {
      return { ok: true, ignored: true, reason: 'MISSING_ISSUE_KEY' };
    }

    // Fast-exit #1: inspect changelog BEFORE touching KVS or Jira API
    const changelogItems = event?.changelog?.items ?? [];
    const changes = extractRelevantChangelogChanges(changelogItems);
    if (!changes.dueDateChanged && !changes.statusChanged) {
      return { ok: true, ignored: true, reason: 'NO_RELEVANT_CHANGELOG' };
    }

    // Fast-exit #2: unbound Jira issues exit cleanly
    const binding = await store.lookupIssueBinding(issueKey);
    if (!binding) {
      return { ok: true, ignored: true, reason: 'UNBOUND_ISSUE' };
    }

    const loaded = await store.loadCampaign(binding.campaignId);
    if (!loaded) {
      return { ok: true, ignored: true, reason: 'CAMPAIGN_NOT_FOUND' };
    }

    const launch = loaded.snapshot.launches.find((l) => l.id === binding.launchId);
    if (!launch) {
      return { ok: true, ignored: true, reason: 'UNBOUND_ISSUE' };
    }

    const evaluation = deps.evaluateLaunch
      ? deps.evaluateLaunch(loaded.snapshot, launch.id)
      : undefined;

    const liveDueDate =
      changes.dueDateTo ??
      (typeof event.issue?.fields?.duedate === 'string'
        ? event.issue.fields.duedate.slice(0, 10)
        : null);
    const liveStatusName =
      changes.statusTo || event.issue?.fields?.status?.name || '';
    const liveStatusCat = (
      event.issue?.fields?.status?.statusCategory?.key ?? ''
    ).toLowerCase();

    let driftKind: DriftAlertSummary['driftKind'] | null = null;
    let summary = '';
    const deltas: AuditEventDelta[] = [];
    let clearanceState: ClearanceState | undefined = evaluation?.clearanceState;
    let mediaAtRiskUsd = evaluation?.mediaAtRiskUsd ?? launch.mediaBudgetUsd;

    // Detect DUE_DATE_SLIP: Jira due date changed away from tracked launch windowEndIso
    if (
      changes.dueDateChanged &&
      liveDueDate &&
      ISO_DATE_RE.test(liveDueDate) &&
      liveDueDate !== launch.windowEndIso
    ) {
      // Check counterfactual clearance if the due date moved later than windowEndIso
      let projectedEval = evaluation;
      if (deps.evaluateLaunch && liveDueDate > launch.windowEndIso) {
        const shiftedSnapshot: CampaignSnapshot = {
          ...loaded.snapshot,
          launches: loaded.snapshot.launches.map((l) =>
            l.id === launch.id ? { ...l, windowEndIso: liveDueDate } : l,
          ),
        };
        projectedEval = deps.evaluateLaunch(shiftedSnapshot, launch.id);
      }

      driftKind = 'DUE_DATE_SLIP';
      clearanceState = projectedEval?.clearanceState ?? evaluation?.clearanceState;
      mediaAtRiskUsd =
        projectedEval && !projectedEval.isCleared
          ? projectedEval.mediaAtRiskUsd
          : launch.mediaBudgetUsd;

      const slipDirection = liveDueDate > launch.windowEndIso ? 'slipped' : 'shifted';
      summary = `Jira due date on ${issueKey} (${launch.launchCode}) ${slipDirection} from ${launch.windowEndIso} to ${liveDueDate}${
        projectedEval && !projectedEval.isCleared
          ? ` — ${projectedEval.clearanceState} ($${projectedEval.mediaAtRiskUsd.toLocaleString('en-US')} at risk)`
          : ' — review window alignment in RightsWindow Studio'
      }.`;
      deltas.push({
        entityKind: 'JIRA_ISSUE',
        entityId: issueKey,
        field: 'duedate',
        before: changes.dueDateFrom ?? launch.windowEndIso,
        after: liveDueDate,
      });
    } else if (changes.statusChanged) {
      // Detect STATUS_UNVERIFIED_TRANSITION: issue moved to Done/Live while NOT cleared
      const movedToLiveOrDone =
        liveStatusCat === 'done' || LIVE_STATUS_RE.test(liveStatusName);
      const isCleared = evaluation ? evaluation.isCleared : false;

      if (movedToLiveOrDone && !isCleared) {
        driftKind = 'STATUS_UNVERIFIED_TRANSITION';
        summary = `Jira issue ${issueKey} (${launch.launchCode}) transitioned to "${liveStatusName}" while clearance is ${
          clearanceState ?? 'UNVERIFIED'
        } ($${mediaAtRiskUsd.toLocaleString('en-US')} media spend at risk).`;
        deltas.push({
          entityKind: 'JIRA_ISSUE',
          entityId: issueKey,
          field: 'status',
          before: changes.statusFrom || 'Unknown',
          after: liveStatusName,
        });
      }
    }

    if (!driftKind) {
      return { ok: true, ignored: true, reason: 'NO_DRIFT_DETECTED' };
    }

    // Deduplication: never spam identical active drift alerts/events
    const isDuplicate = await store.hasDuplicateDriftAlert(binding.campaignId, {
      issueKey,
      driftKind,
      jiraDueDate: liveDueDate,
      jiraStatusName: liveStatusName || undefined,
    });
    if (isDuplicate) {
      return { ok: true, ignored: true, reason: 'DUPLICATE_DRIFT' };
    }

    const nowIso = new Date().toISOString();
    const nextSequence = loaded.meta.eventCount + 1;
    const auditEvent = buildEvent({
      sequence: nextSequence,
      previousHash: loaded.head.eventHash,
      timestampIso: nowIso,
      actorAccountId: 'system:jira-trigger',
      actorDisplayName: 'Jira Drift Monitor',
      actionType: 'DRIFT_DETECTED',
      summary,
      snapshotRevision: loaded.snapshot.revision,
      deltas,
    });

    const driftAlert: DriftAlertSummary = {
      eventSequence: auditEvent.sequence,
      eventHash: auditEvent.eventHash,
      issueKey,
      launchId: launch.id,
      launchCode: launch.launchCode,
      driftKind,
      ...(liveStatusName ? { jiraStatusName: liveStatusName } : {}),
      jiraDueDate: liveDueDate,
      ...(clearanceState ? { clearanceState } : {}),
      mediaAtRiskUsd,
      summary,
      detectedAtIso: nowIso,
    };

    await store.appendAuditEventAtomically({
      campaignId: binding.campaignId,
      expectedStamp: loaded.head.stamp,
      event: auditEvent,
      driftAlert,
    });

    return {
      ok: true,
      driftRecorded: true,
      driftKind,
      eventSequence: auditEvent.sequence,
    };
  };
}
