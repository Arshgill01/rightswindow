import { randomUUID } from 'node:crypto';
import api, { getAppContext, type APIResponse, type RequestInit, type Route, route } from '@forge/api';
import type {
  CampaignClearanceSummary,
  CampaignLaunch,
  CampaignSnapshot,
  Id,
  LaunchClearanceEvaluation,
  WorkflowGateProjection,
  WorkflowGateWiringStatus,
} from '../domain/rightswindow/types';
import type {
  CompatibleProjectInfo,
  CompatibleProjectsResponse,
  CurrentUserInfo,
  JiraIssueLiveStatus,
  JiraSearchCandidate,
  PrimeUserConsentResponse,
} from '../handlers/resolverContract';
import type { RightsStore } from '../storage/rightsStore';
import { isNeedsAuthenticationError, RightsServiceError } from './authErrors';

export const APP_ARI = 'ari:cloud:ecosystem::app/d5449982-8f49-4701-801b-8834c0311467' as const;
export const MCP_ENDPOINT_URL =
  'https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467' as const;
export const CLEARANCE_PROPERTY_KEY = 'com.rightswindow.clearance' as const;
export const RECEIPT_PROPERTY_KEY = 'com.rightswindow.receipt' as const;
export const WORKFLOW_VALIDATOR_KEY = 'rw-clearance-gate' as const;
export const WORKFLOW_VALIDATOR_RULE_KEY = `${APP_ARI}/${WORKFLOW_VALIDATOR_KEY}` as const;
export const EXAMPLE_ISSUE_PREFIX = '[RightsWindow Example]' as const;
export const EXAMPLE_ISSUE_LABEL = 'rightswindow-example' as const;

// ---------------------------------------------------------------------------
// Projected Issue Property Shape (matches manifest.yml entityProperty & gate)
// ---------------------------------------------------------------------------

export interface ClearanceIssuePropertyPayload {
  campaignId: Id;
  launchId: Id;
  launchCode: string;
  territory: string;
  clearanceState: LaunchClearanceEvaluation['clearanceState'];
  /** Stored as string 'true' | 'false' to match manifest.yml jira:entityProperty type: string. */
  isCleared: 'true' | 'false';
  blockedAssetCount: number;
  mediaAtRiskUsd: number;
  /** Stored as string 'true' | 'false' to match manifest.yml jira:entityProperty type: string. */
  hasExclusivityClash: 'true' | 'false';
  blockedAssetIds: Id[];
  earliestExpiryIso: string | null;
  certificateHash: string;
  snapshotRevision: number;
  gate: WorkflowGateProjection;
  updatedAtIso: string;
}

// ---------------------------------------------------------------------------
// Injectable Jira REST Transport (real @forge/api in prod; mockable in tests)
// ---------------------------------------------------------------------------

export interface JiraTransport {
  requestAsUser(url: Route, init?: RequestInit): Promise<APIResponse>;
  requestAsApp(url: Route, init?: RequestInit): Promise<APIResponse>;
}

export function createForgeJiraTransport(): JiraTransport {
  return {
    requestAsUser: (url, init) => api.asUser().requestJira(url, init),
    requestAsApp: (url, init) => api.asApp().requestJira(url, init),
  };
}

// ---------------------------------------------------------------------------
// ADF & Receipt Helpers
// ---------------------------------------------------------------------------

export interface JiraCommentRecord {
  id?: string;
  body?: unknown;
  properties?: Array<{ key?: string; value?: unknown }>;
}

function extractAdfText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  const n = node as { text?: unknown; content?: unknown[] };
  let out = typeof n.text === 'string' ? n.text : '';
  if (Array.isArray(n.content)) {
    for (const child of n.content) {
      out += ` ${extractAdfText(child)}`;
    }
  }
  return out;
}

/**
 * Returns true iff a Jira comment is a deterministic RightsWindow Clearance
 * Receipt comment (identified via its `com.rightswindow.receipt` property OR
 * deterministic ADF marker token). Any non-matching comment is treated as a
 * human comment that MUST be preserved on demo reset!
 */
export function isRightsWindowReceiptComment(comment: JiraCommentRecord): boolean {
  if (Array.isArray(comment.properties)) {
    for (const prop of comment.properties) {
      if (prop?.key === RECEIPT_PROPERTY_KEY) {
        return true;
      }
    }
  }
  const text = extractAdfText(comment.body);
  return text.includes(RECEIPT_PROPERTY_KEY);
}

export interface ClearanceReceiptInput {
  campaignId: Id;
  launch: CampaignLaunch;
  evaluation: LaunchClearanceEvaluation;
  eventLabel: string;
  details?: string;
}

export function buildClearanceReceiptAdf(input: ClearanceReceiptInput): Record<string, unknown> {
  const { launch, evaluation, eventLabel, details } = input;
  const statusLine = evaluation.isCleared
    ? `CLEARED (${evaluation.clearanceState}) — $${evaluation.mediaBudgetUsd.toLocaleString('en-US')} media budget protected`
    : `BLOCKED (${evaluation.clearanceState}) — $${evaluation.mediaAtRiskUsd.toLocaleString('en-US')} media spend at risk`;

  const primaryWitness = evaluation.violations[0]?.witness.formattedPath ?? 'All 4D proofs verified';
  const certPrefix = evaluation.certificate.digestSha256.slice(0, 16);

  const paragraphs: Array<Record<string, unknown>> = [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: `RightsWindow Clearance Receipt — ${eventLabel}`, marks: [{ type: 'strong' }] },
      ],
    },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: `${launch.launchCode} (${launch.regionLabel}): ${statusLine}` },
      ],
    },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: `Window: ${launch.windowStartIso} to ${launch.windowEndIso} | Primary Proof: ${primaryWitness}` },
      ],
    },
  ];

  if (details) {
    paragraphs.push({
      type: 'paragraph',
      content: [{ type: 'text', text: details }],
    });
  }

  paragraphs.push({
    type: 'paragraph',
    content: [
      {
        type: 'text',
        text: `[${RECEIPT_PROPERTY_KEY} | rev:${evaluation.certificate.snapshotRevision} | cert:${certPrefix}]`,
        marks: [{ type: 'code' }],
      },
    ],
  });

  return {
    version: 1,
    type: 'doc',
    content: [
      {
        type: 'panel',
        attrs: { panelType: evaluation.isCleared ? 'success' : 'error' },
        content: paragraphs,
      },
    ],
  };
}

export function buildClearancePropertyPayload(
  campaignId: Id,
  launch: CampaignLaunch,
  evaluation: LaunchClearanceEvaluation,
): ClearanceIssuePropertyPayload {
  return {
    campaignId,
    launchId: launch.id,
    launchCode: launch.launchCode,
    territory: launch.territories.join(','),
    clearanceState: evaluation.clearanceState,
    isCleared: evaluation.isCleared ? 'true' : 'false',
    blockedAssetCount: evaluation.blockedAssetIds.length,
    mediaAtRiskUsd: evaluation.mediaAtRiskUsd,
    hasExclusivityClash: evaluation.hasExclusivityClash ? 'true' : 'false',
    blockedAssetIds: [...evaluation.blockedAssetIds],
    earliestExpiryIso: evaluation.earliestExpiryIso,
    certificateHash: evaluation.certificate.digestSha256,
    snapshotRevision: evaluation.certificate.snapshotRevision,
    gate: evaluation.workflowGate,
    updatedAtIso: evaluation.workflowGate.projectedAtIso,
  };
}

function escapeJqlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n\t]/g, ' ').trim();
}

const VALID_ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{1,19}-\d{1,10}$/;

function isValidIssueKey(key: string): boolean {
  return VALID_ISSUE_KEY_RE.test(key);
}

async function safeJson<T>(res: APIResponse): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// JiraAdapter — asUser() Cloud v3 Adapter + Auto-Wired Gate + Receipt-Safe GC
// ---------------------------------------------------------------------------

export interface CreateExampleIssuesInput {
  projectKey: string;
  issueTypeId?: string;
  supportsDueDate?: boolean;
  campaignName: string;
  launches: CampaignLaunch[];
}

export interface CreatedIssueRecord {
  launchId: Id;
  issueId: string;
  issueKey: string;
  summary: string;
}

export interface DeleteOrUnbindResult {
  deletedIssueKeys: string[];
  unboundIssueKeys: string[];
  skippedIssueKeys: string[];
}

export class JiraAdapter {
  private readonly transport: JiraTransport;

  constructor(transport: JiraTransport = createForgeJiraTransport()) {
    this.transport = transport;
  }

  private async requestUser(url: Route, init?: RequestInit): Promise<APIResponse> {
    try {
      return await this.transport.requestAsUser(url, init);
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      throw err;
    }
  }

  private async requestApp(url: Route, init?: RequestInit): Promise<APIResponse> {
    return this.transport.requestAsApp(url, init);
  }

  // ---- Identity & Consent Priming -----------------------------------------

  async getCurrentUser(): Promise<CurrentUserInfo> {
    const res = await this.requestUser(route`/rest/api/3/myself`);
    if (res.status === 401 || res.status === 403) {
      throw new RightsServiceError(
        'FORBIDDEN',
        `Unable to read Jira user profile (HTTP ${res.status}).`,
      );
    }
    if (!res.ok) {
      throw new RightsServiceError(
        'INTERNAL_ERROR',
        `Jira /myself failed with HTTP ${res.status}.`,
      );
    }
    const data = await safeJson<{
      accountId?: string;
      displayName?: string;
      avatarUrls?: Record<string, string>;
    }>(res);
    return {
      accountId: data?.accountId ?? 'unknown-user',
      displayName: data?.displayName ?? 'Jira User',
      avatarUrl: data?.avatarUrls?.['48x48'] ?? data?.avatarUrls?.['32x32'],
    };
  }

  async primeUserConsent(): Promise<PrimeUserConsentResponse> {
    const currentUser = await this.getCurrentUser();
    return {
      consented: true,
      currentUser,
      checkedAtIso: new Date().toISOString(),
    };
  }

  // ---- Lazy Compatible Project Discovery (NEVER called by getBootstrap) ---

  async discoverCompatibleProjects(): Promise<CompatibleProjectsResponse> {
    const fetchedAtIso = new Date().toISOString();
    const filteredNotes: string[] = [];

    const searchRes = await this.requestUser(
      route`/rest/api/3/project/search?maxResults=50&status=live`,
    );
    if (searchRes.status === 401 || searchRes.status === 403) {
      throw new RightsServiceError(
        'FORBIDDEN',
        'Insufficient Jira permission to list projects.',
      );
    }
    if (!searchRes.ok) {
      throw new RightsServiceError(
        'INTERNAL_ERROR',
        `Jira project discovery failed with HTTP ${searchRes.status}.`,
      );
    }

    const searchBody = await safeJson<{
      values?: Array<{
        id: string;
        key: string;
        name: string;
        style?: string;
        projectTypeKey?: string;
        archived?: boolean;
        deleted?: boolean;
      }>;
    }>(searchRes);

    const rawProjects = (searchBody?.values ?? []).filter((p) => {
      if (p.archived || p.deleted) {
        filteredNotes.push(`Skipped ${p.key}: archived or deleted.`);
        return false;
      }
      return true;
    });

    // Limit createmeta fan-out to first 15 live projects for snappy modal UX
    const candidates = rawProjects.slice(0, 15);
    if (rawProjects.length > 15) {
      filteredNotes.push(`Inspected first 15 of ${rawProjects.length} live projects.`);
    }

    const discovered = await Promise.all(
      candidates.map(async (proj): Promise<CompatibleProjectInfo | null> => {
        try {
          const metaRes = await this.requestUser(
            route`/rest/api/3/issue/createmeta/${proj.key}/issuetypes`,
          );
          if (!metaRes.ok) {
            filteredNotes.push(`Skipped ${proj.key}: cannot inspect creatable issue types (HTTP ${metaRes.status}).`);
            return null;
          }
          const meta = await safeJson<{
            issueTypes?: Array<{ id: string; name: string; subtask?: boolean }>;
            values?: Array<{ id: string; name: string; subtask?: boolean }>;
          }>(metaRes);
          const types = (meta?.issueTypes ?? meta?.values ?? []).filter((t) => !t.subtask);
          if (types.length === 0) {
            filteredNotes.push(`Skipped ${proj.key}: no creatable non-subtask issue types.`);
            return null;
          }
          // Prefer Task > Story > Campaign > first standard type
          const preferred =
            types.find((t) => /^task$/i.test(t.name)) ??
            types.find((t) => /campaign|launch|deliverable/i.test(t.name)) ??
            types.find((t) => /^story$/i.test(t.name)) ??
            types[0];

          let supportsDueDate = true;
          try {
            const fieldsRes = await this.requestUser(
              route`/rest/api/3/issue/createmeta/${proj.key}/issuetypes/${preferred.id}`,
            );
            if (fieldsRes.ok) {
              const fieldsBody = await safeJson<{
                fields?: Array<{ fieldId?: string; key?: string }>;
                values?: Array<{ fieldId?: string; key?: string }>;
              }>(fieldsRes);
              const fields = fieldsBody?.fields ?? fieldsBody?.values ?? [];
              if (fields.length > 0) {
                supportsDueDate = fields.some(
                  (f) => f.fieldId === 'duedate' || f.key === 'duedate',
                );
              }
            }
          } catch (err) {
            if (isNeedsAuthenticationError(err)) throw err;
            supportsDueDate = true;
          }

          return {
            id: proj.id,
            key: proj.key,
            name: proj.name,
            style: proj.style ?? 'classic',
            projectTypeKey: proj.projectTypeKey ?? 'business',
            issueTypeId: preferred.id,
            issueTypeName: preferred.name,
            supportsDueDate,
          };
        } catch (err) {
          if (isNeedsAuthenticationError(err)) throw err;
          filteredNotes.push(`Skipped ${proj.key}: metadata check error.`);
          return null;
        }
      }),
    );

    const projects = discovered
      .filter((p): p is CompatibleProjectInfo => p !== null)
      .sort((a, b) => {
        // Prioritize Jira Business projects first for Marketing/Brand teams
        const aBiz = a.projectTypeKey === 'business' ? 0 : 1;
        const bBiz = b.projectTypeKey === 'business' ? 0 : 1;
        if (aBiz !== bBiz) return aBiz - bBiz;
        return a.key.localeCompare(b.key);
      });

    return {
      projects,
      filteredNotes,
      fetchedAtIso,
    };
  }

  // ---- Batch Live Issue Status (1 REST call in happy path; fail-closed) ---

  async getIssuesLiveStatus(
    issueKeys: string[],
  ): Promise<Record<string, JiraIssueLiveStatus>> {
    const validKeys = Array.from(new Set(issueKeys.filter(isValidIssueKey)));
    if (validKeys.length === 0) return {};

    const result: Record<string, JiraIssueLiveStatus> = {};

    // Fast path: 1 single asUser() JQL search call (Jira filters out 403 issues natively!)
    const jql = `key in (${validKeys.join(',')})`;
    const searchRes = await this.requestUser(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        jql,
        maxResults: Math.min(100, validKeys.length),
        fields: ['summary', 'status', 'duedate', 'project'],
      }),
    });

    if (searchRes.ok) {
      const body = await safeJson<{
        issues?: Array<{
          id: string;
          key: string;
          fields?: {
            summary?: string;
            duedate?: string | null;
            status?: { name?: string; statusCategory?: { key?: string } };
          };
        }>;
      }>(searchRes);

      const seen = new Set<string>();
      for (const issue of body?.issues ?? []) {
        seen.add(issue.key);
        result[issue.key] = {
          issueId: issue.id,
          issueKey: issue.key,
          summary: issue.fields?.summary ?? issue.key,
          statusName: issue.fields?.status?.name ?? 'Unknown',
          statusCategoryKey: issue.fields?.status?.statusCategory?.key ?? 'undefined',
          dueDate: issue.fields?.duedate ?? null,
          accessible: true,
        };
      }

      // Any requested key NOT returned by asUser() search is fail-closed inaccessible!
      for (const key of validKeys) {
        if (!seen.has(key)) {
          result[key] = {
            issueId: '',
            issueKey: key,
            summary: '[Restricted Launch]',
            statusName: 'Restricted',
            statusCategoryKey: 'undefined',
            dueDate: null,
            accessible: false,
            errorCode: 'FORBIDDEN',
          };
        }
      }
      return result;
    }

    // Fallback when Jira returns 400 (e.g. one key was deleted or user cannot reference it in JQL)
    const perIssue = await Promise.all(
      validKeys.map((key) => this.getSingleIssueLiveStatus(key)),
    );
    for (const status of perIssue) {
      result[status.issueKey] = status;
    }
    return result;
  }

  async getSingleIssueLiveStatus(issueKey: string): Promise<JiraIssueLiveStatus> {
    if (!isValidIssueKey(issueKey)) {
      return {
        issueId: '',
        issueKey,
        summary: '[Restricted Launch]',
        statusName: 'Unknown',
        statusCategoryKey: 'undefined',
        dueDate: null,
        accessible: false,
        errorCode: 'NOT_FOUND',
      };
    }

    const res = await this.requestUser(
      route`/rest/api/3/issue/${issueKey}?fields=summary,status,duedate,project`,
    );

    if (res.status === 403 || res.status === 401) {
      return {
        issueId: '',
        issueKey,
        summary: '[Restricted Launch]',
        statusName: 'Restricted',
        statusCategoryKey: 'undefined',
        dueDate: null,
        accessible: false,
        errorCode: 'FORBIDDEN',
      };
    }

    if (res.status === 404) {
      return {
        issueId: '',
        issueKey,
        summary: '[Restricted Launch]',
        statusName: 'Not Found',
        statusCategoryKey: 'undefined',
        dueDate: null,
        accessible: false,
        errorCode: 'NOT_FOUND',
      };
    }

    if (!res.ok) {
      // Fail-closed on unexpected error
      return {
        issueId: '',
        issueKey,
        summary: '[Restricted Launch]',
        statusName: 'Unavailable',
        statusCategoryKey: 'undefined',
        dueDate: null,
        accessible: false,
        errorCode: 'FORBIDDEN',
      };
    }

    const body = await safeJson<{
      id: string;
      key: string;
      fields?: {
        summary?: string;
        duedate?: string | null;
        status?: { name?: string; statusCategory?: { key?: string } };
      };
    }>(res);

    return {
      issueId: body?.id ?? '',
      issueKey: body?.key ?? issueKey,
      summary: body?.fields?.summary ?? issueKey,
      statusName: body?.fields?.status?.name ?? 'Unknown',
      statusCategoryKey: body?.fields?.status?.statusCategory?.key ?? 'undefined',
      dueDate: body?.fields?.duedate ?? null,
      accessible: true,
    };
  }

  async searchIssues(query: string, projectKey?: string): Promise<JiraSearchCandidate[]> {
    const trimmed = query.trim();
    const clauses: string[] = [];

    if (projectKey && /^[A-Z][A-Z0-9_]{1,19}$/.test(projectKey.trim())) {
      clauses.push(`project = "${escapeJqlString(projectKey.trim())}"`);
    }

    if (trimmed.length > 0) {
      if (isValidIssueKey(trimmed.toUpperCase())) {
        clauses.push(`key = ${trimmed.toUpperCase()}`);
      } else {
        const escaped = escapeJqlString(trimmed);
        clauses.push(`summary ~ "${escaped}"`);
      }
    }

    const jql = clauses.length > 0
      ? `${clauses.join(' AND ')} ORDER BY updated DESC`
      : 'ORDER BY updated DESC';

    const res = await this.requestUser(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        jql,
        maxResults: 20,
        fields: ['summary', 'status', 'duedate', 'project'],
      }),
    });

    if (!res.ok) {
      return [];
    }

    const body = await safeJson<{
      issues?: Array<{
        id: string;
        key: string;
        fields?: {
          summary?: string;
          duedate?: string | null;
          project?: { key?: string };
          status?: { name?: string };
        };
      }>;
    }>(res);

    return (body?.issues ?? []).map((item) => ({
      issueId: item.id,
      issueKey: item.key,
      summary: item.fields?.summary ?? item.key,
      projectKey: item.fields?.project?.key ?? projectKey ?? '',
      statusName: item.fields?.status?.name ?? 'Unknown',
      dueDate: item.fields?.duedate ?? null,
    }));
  }

  // ---- Seed Example Issues (Fast Bulk + Single Fallback) ------------------

  async createExampleIssues(
    input: CreateExampleIssuesInput,
  ): Promise<Record<Id, CreatedIssueRecord>> {
    const { projectKey, issueTypeId, supportsDueDate = true, campaignName, launches } = input;
    const resolvedIssueTypeId = issueTypeId ?? (await this.resolveDefaultIssueTypeId(projectKey));

    const buildIssuePayload = (launch: CampaignLaunch, includeDueDate: boolean) => {
      const summary = `${EXAMPLE_ISSUE_PREFIX} ${launch.launchCode} — ${launch.name}`;
      const descriptionLines = [
        `RightsWindow campaign launch ticket for ${campaignName}.`,
        `Region: ${launch.regionLabel} | Territories: ${launch.territories.join(', ')} | Channels: ${launch.channels.join(', ')}`,
        `Launch Window: ${launch.windowStartIso} to ${launch.windowEndIso} | Media Budget: $${launch.mediaBudgetUsd.toLocaleString('en-US')}`,
      ];
      if (launch.seededAgencyRiderText) {
        descriptionLines.push('', '--- Agency Amendment Email / Rights Rider ---', launch.seededAgencyRiderText);
      }

      const fields: Record<string, unknown> = {
        project: { key: projectKey },
        summary,
        issuetype: resolvedIssueTypeId ? { id: resolvedIssueTypeId } : { name: 'Task' },
        labels: [EXAMPLE_ISSUE_LABEL],
        description: {
          version: 1,
          type: 'doc',
          content: descriptionLines.map((line) => ({
            type: 'paragraph',
            content: line.length > 0 ? [{ type: 'text', text: line }] : [],
          })),
        },
      };
      if (includeDueDate) {
        fields.duedate = launch.windowEndIso;
      }
      return { fields, summary };
    };

    const created: Record<Id, CreatedIssueRecord> = {};

    // Fast path: 1 single POST /rest/api/3/issue/bulk call
    const bulkPayloads = launches.map((l) => buildIssuePayload(l, supportsDueDate));
    const bulkRes = await this.requestUser(route`/rest/api/3/issue/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        issueUpdates: bulkPayloads.map((p) => ({ fields: p.fields })),
      }),
    });

    if (bulkRes.ok) {
      const body = await safeJson<{
        issues?: Array<{ id: string; key: string }>;
        errors?: Array<unknown>;
      }>(bulkRes);
      if (Array.isArray(body?.issues) && body.issues.length === launches.length) {
        for (let i = 0; i < launches.length; i += 1) {
          const launch = launches[i];
          const issue = body.issues[i];
          created[launch.id] = {
            launchId: launch.id,
            issueId: issue.id,
            issueKey: issue.key,
            summary: bulkPayloads[i].summary,
          };
        }
        return created;
      }
    }

    // Fallback: create individually (retrying without duedate if screen rejects duedate)
    await Promise.all(
      launches.map(async (launch) => {
        const firstAttempt = buildIssuePayload(launch, supportsDueDate);
        let res = await this.requestUser(route`/rest/api/3/issue`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ fields: firstAttempt.fields }),
        });

        if (res.status === 400 && supportsDueDate) {
          const retryPayload = buildIssuePayload(launch, false);
          res = await this.requestUser(route`/rest/api/3/issue`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ fields: retryPayload.fields }),
          });
        }

        if (!res.ok) {
          throw new RightsServiceError(
            'INTERNAL_ERROR',
            `Failed to create Jira launch ticket for ${launch.launchCode} in project ${projectKey} (HTTP ${res.status}).`,
          );
        }

        const body = await safeJson<{ id: string; key: string }>(res);
        if (!body?.key) {
          throw new RightsServiceError(
            'INTERNAL_ERROR',
            `Jira returned an invalid issue payload while creating ${launch.launchCode}.`,
          );
        }

        created[launch.id] = {
          launchId: launch.id,
          issueId: body.id,
          issueKey: body.key,
          summary: firstAttempt.summary,
        };
      }),
    );

    return created;
  }

  private async resolveDefaultIssueTypeId(projectKey: string): Promise<string | undefined> {
    try {
      const res = await this.requestUser(
        route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`,
      );
      if (!res.ok) return undefined;
      const body = await safeJson<{
        issueTypes?: Array<{ id: string; name: string; subtask?: boolean }>;
        values?: Array<{ id: string; name: string; subtask?: boolean }>;
      }>(res);
      const types = (body?.issueTypes ?? body?.values ?? []).filter((t) => !t.subtask);
      const preferred =
        types.find((t) => /^task$/i.test(t.name)) ??
        types.find((t) => /^story$/i.test(t.name)) ??
        types[0];
      return preferred?.id;
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      return undefined;
    }
  }

  // ---- 1-Click Auto-Wire rw-clearance-gate Workflow Validator -------------

  private resolveDefaultGateExtensionAri(): string {
    let appId = 'd5449982-8f49-4701-801b-8834c0311467';
    let envId: string | undefined;
    try {
      const ctx = getAppContext();
      const appStr = ctx?.appAri?.toString?.() ?? '';
      const appMatch = appStr.match(/\/([^/]+)$/);
      if (appMatch?.[1]) appId = appMatch[1];
      const envStr = ctx?.environmentAri?.toString?.() ?? '';
      const envMatch = envStr.match(/\/([^/]+)$/);
      if (envMatch?.[1]) envId = envMatch[1];
    } catch {
      // Non-Forge test runtime: fall back to manifest app UUID.
    }
    return envId
      ? `ari:cloud:ecosystem::extension/${appId}/${envId}/static/${WORKFLOW_VALIDATOR_KEY}`
      : `ari:cloud:ecosystem::extension/${appId}/static/${WORKFLOW_VALIDATOR_KEY}`;
  }

  private extractGateExtensionAriFromCapabilities(payload: unknown): string | undefined {
    if (!payload || typeof payload !== 'object') return undefined;
    const candidates: Array<Record<string, unknown>> = [];
    const visit = (node: unknown, depth = 0) => {
      if (depth > 5 || node == null) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item, depth + 1);
        return;
      }
      if (typeof node === 'object') {
        const rec = node as Record<string, unknown>;
        if (typeof rec.ruleKey === 'string' || typeof rec.id === 'string') {
          candidates.push(rec);
        }
        for (const val of Object.values(rec)) {
          if (val && typeof val === 'object') visit(val, depth + 1);
        }
      }
    };
    visit(payload);
    for (const item of candidates) {
      const id = typeof item.id === 'string' ? item.id : '';
      const ruleKey = typeof item.ruleKey === 'string' ? item.ruleKey : '';
      const name = typeof item.name === 'string' ? item.name : '';
      const params =
        item.parameters && typeof item.parameters === 'object' && !Array.isArray(item.parameters)
          ? (item.parameters as Record<string, unknown>)
          : undefined;
      const paramKey = typeof params?.key === 'string' ? params.key : '';
      if (
        id.includes(WORKFLOW_VALIDATOR_KEY) ||
        paramKey.includes(WORKFLOW_VALIDATOR_KEY) ||
        ruleKey.includes(WORKFLOW_VALIDATOR_KEY) ||
        name.toLowerCase().includes('rightswindow campaign clearance gate')
      ) {
        if (paramKey.includes(WORKFLOW_VALIDATOR_KEY)) return paramKey;
        if (id.includes(WORKFLOW_VALIDATOR_KEY)) return id;
      }
    }
    return undefined;
  }

  async autoWireWorkflowGate(
    projectKey: string,
    issueTypeId?: string,
  ): Promise<WorkflowGateWiringStatus> {
    const checkedAtIso = new Date().toISOString();

    try {
      // 1. Inspect project metadata to resolve numeric projectId (supports both classic & team-managed projects)
      const projRes = await this.requestUser(route`/rest/api/3/project/${projectKey}`);
      if (projRes.status === 401 || projRes.status === 403) {
        return {
          mode: 'FALLBACK_DRIFT_ONLY',
          message:
            'Non-admin permissions: workflow auto-wiring requires Jira Admin permission. Real-time drift alarms (DRIFT_DETECTED) and RightsWindow Studio enforcement remain active.',
          checkedAtIso,
        };
      }
      if (!projRes.ok) {
        return {
          mode: 'MANUAL_REQUIRED',
          message: `Could not inspect project ${projectKey} (HTTP ${projRes.status}). Add "RightsWindow Campaign Clearance Gate" to your Launch/Done transition manually; drift alarms remain active.`,
          checkedAtIso,
        };
      }

      const proj = await safeJson<{ id?: string; style?: string; name?: string }>(projRes);
      if (!proj?.id) {
        return {
          mode: 'MANUAL_REQUIRED',
          message: `Project ${projectKey} did not expose a project ID for workflow wiring; drift alarms remain active.`,
          checkedAtIso,
        };
      }

      const resolvedIssueTypeId = issueTypeId ?? (await this.resolveDefaultIssueTypeId(projectKey));

      // 2. Read workflow via Jira Cloud v3 bulk workflows API.
      // Prefer projectAndIssueTypes (works for BOTH company-managed & team-managed projects);
      // fall back to workflowscheme/project -> workflowNames when createmeta is unavailable.
      let workflowName = 'jira';
      let wfReadRes: APIResponse | undefined;

      if (resolvedIssueTypeId) {
        wfReadRes = await this.requestUser(route`/rest/api/3/workflows`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            projectAndIssueTypes: [{ projectId: String(proj.id), issueTypeId: String(resolvedIssueTypeId) }],
          }),
        });
        if (!wfReadRes.ok && wfReadRes.status !== 401 && wfReadRes.status !== 403) {
          wfReadRes = undefined;
        }
      }

      if (!wfReadRes) {
        const schemeRes = await this.requestUser(
          route`/rest/api/3/workflowscheme/project?projectId=${proj.id}`,
        );
        if (schemeRes.status === 401 || schemeRes.status === 403) {
          return {
            mode: 'FALLBACK_DRIFT_ONLY',
            message:
              'Non-admin user: Jira workflow scheme inspection requires Jira Admin permission. Real-time drift alarms (DRIFT_DETECTED) remain active; ask a Jira Admin to attach "RightsWindow Campaign Clearance Gate".',
            checkedAtIso,
          };
        }
        if (!schemeRes.ok) {
          return {
            mode: 'MANUAL_REQUIRED',
            message: `Unable to read workflow scheme for ${projectKey} (HTTP ${schemeRes.status}). Real-time drift alarms remain active.`,
            checkedAtIso,
          };
        }

        const schemeBody = await safeJson<{
          values?: Array<{
            workflowScheme?: {
              id?: number;
              name?: string;
              defaultWorkflow?: string;
              issueTypeMappings?: Record<string, string>;
            };
          }>;
        }>(schemeRes);

        workflowName = schemeBody?.values?.[0]?.workflowScheme?.defaultWorkflow ?? 'jira';

        wfReadRes = await this.requestUser(route`/rest/api/3/workflows`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            workflowNames: [workflowName],
          }),
        });
      }

      if (wfReadRes.status === 401 || wfReadRes.status === 403) {
        return {
          mode: 'FALLBACK_DRIFT_ONLY',
          workflowName,
          message:
            'Non-admin user: workflow update requires Jira Admin permission. Real-time drift alarms (DRIFT_DETECTED) remain active.',
          checkedAtIso,
        };
      }
      if (!wfReadRes.ok) {
        return {
          mode: 'MANUAL_REQUIRED',
          workflowName,
          message: `Could not read workflow "${workflowName}" (HTTP ${wfReadRes.status}). Attach "RightsWindow Campaign Clearance Gate" manually in Jira Workflows.`,
          checkedAtIso,
        };
      }

      interface WorkflowTransition {
        id: string;
        name: string;
        toStatusReference?: string;
        type?: string;
        validators?: Array<{
          ruleKey?: string;
          parameters?: Record<string, string>;
        }>;
        [key: string]: unknown;
      }

      interface WorkflowDefinition {
        id: string;
        name: string;
        description?: string;
        isEditable?: boolean;
        startPointLayout?: unknown;
        loopedTransitionContainerLayout?: unknown;
        version?: { versionNumber: number; id: string };
        statuses?: Array<{
          statusReference: string;
          layout?: unknown;
          properties?: Record<string, string>;
          name?: string;
          statusCategory?: string;
        }>;
        transitions?: WorkflowTransition[];
      }

      const wfBody = await safeJson<{
        workflows?: WorkflowDefinition[];
        statuses?: Array<{
          id?: string;
          statusReference?: string;
          name?: string;
          description?: string;
          statusCategory?: string;
        }>;
      }>(wfReadRes);

      const wf = wfBody?.workflows?.[0];
      if (!wf) {
        return {
          mode: 'MANUAL_REQUIRED',
          workflowName,
          message: `Workflow "${workflowName}" was not returned by Jira. Attach "RightsWindow Campaign Clearance Gate" manually.`,
          checkedAtIso,
        };
      }

      const transitions = wf.transitions ?? [];
      const isRwGateValidator = (v: { ruleKey?: string; parameters?: Record<string, string> }) => {
        const hay = [v.ruleKey ?? '', v.parameters?.key ?? '', v.parameters?.appKey ?? ''].join(' ');
        return (
          v.ruleKey === WORKFLOW_VALIDATOR_RULE_KEY ||
          hay.includes(WORKFLOW_VALIDATOR_KEY)
        );
      };

      // Pick ALL non-initial transitions entering DONE / Launch / Publish / Complete
      const doneStatusRefs = new Set(
        (wfBody?.statuses ?? [])
          .filter(
            (s) =>
              String(s.statusCategory ?? '').toUpperCase() === 'DONE' ||
              /\b(done|complete|live|launch|publish|approv)\b/i.test(s.name ?? ''),
          )
          .map((s) => s.statusReference ?? s.id)
          .filter((x): x is string => Boolean(x)),
      );
      const targetTransitions = transitions.filter(
        (tr) =>
          String(tr.type ?? '').toUpperCase() !== 'INITIAL' &&
          ((tr.toStatusReference && doneStatusRefs.has(tr.toStatusReference)) ||
            /\b(launch|publish|go.?live|approve|complete|done)\b/i.test(tr.name ?? '')),
      );
      const fallbackTransition =
        targetTransitions.length === 0
          ? transitions.find((tr) => String(tr.type ?? '').toUpperCase() !== 'INITIAL')
          : undefined;
      const gatedTransitions = targetTransitions.length > 0
        ? targetTransitions
        : fallbackTransition
          ? [fallbackTransition]
          : [];

      if (gatedTransitions.length === 0) {
        return {
          mode: 'MANUAL_REQUIRED',
          workflowName: wf.name,
          message: `No suitable Launch/Done transition found on workflow "${wf.name}". Add "RightsWindow Campaign Clearance Gate" manually; drift alarms remain active.`,
          checkedAtIso,
        };
      }

      const gatedIds = new Set(gatedTransitions.map((t) => t.id));
      const transitionNames = gatedTransitions.map((t) => t.name).join(', ');

      // Check if rw-clearance-gate is already active on every target transition
      const alreadyWired = gatedTransitions.every((tr) =>
        (tr.validators ?? []).some(isRwGateValidator),
      );
      if (alreadyWired) {
        return {
          mode: 'AUTO_WIRED',
          workflowName: wf.name,
          transitionName: transitionNames,
          message: `RightsWindow Clearance Gate (rw-clearance-gate) is already active on "${wf.name}" -> "${transitionNames}".`,
          checkedAtIso,
        };
      }

      // System read-only workflow cannot be mutated directly
      if (wf.isEditable === false || wf.name === 'jira') {
        return {
          mode: 'MANUAL_REQUIRED',
          workflowName: wf.name,
          message: `Project ${projectKey} uses Jira's read-only system workflow ("${wf.name}"). Copy it to a custom project workflow and attach "RightsWindow Campaign Clearance Gate" to your Launch/Done transition; real-time drift alarms remain active.`,
          checkedAtIso,
        };
      }

      // 3. Discover live Forge extension ARI via /rest/api/3/workflows/capabilities (fallback to getAppContext ARI)
      let extensionAri = this.resolveDefaultGateExtensionAri();
      try {
        const capUrl = resolvedIssueTypeId
          ? route`/rest/api/3/workflows/capabilities?projectId=${String(proj.id)}&issueTypeId=${String(resolvedIssueTypeId)}`
          : route`/rest/api/3/workflows/capabilities?workflowId=${wf.id}`;
        const capRes = await this.requestUser(capUrl);
        if (capRes.ok) {
          const capJson = await safeJson<unknown>(capRes);
          const discovered = this.extractGateExtensionAriFromCapabilities(capJson);
          if (discovered) extensionAri = discovered;
        }
      } catch (capErr) {
        if (isNeedsAuthenticationError(capErr)) throw capErr;
      }

      // 4. Attach exact Jira Cloud v3 forge:expression-validator rule
      const updatedTransitions = transitions.map((tr) => {
        if (!gatedIds.has(tr.id)) return tr;
        if ((tr.validators ?? []).some(isRwGateValidator)) return tr;
        return {
          ...tr,
          validators: [
            ...(tr.validators ?? []),
            {
              ruleKey: 'forge:expression-validator',
              parameters: {
                key: extensionAri,
                config: '{}',
                id: randomUUID(),
                disabled: 'false',
                tag: '',
              },
            },
          ],
        };
      });

      // Strip read-only fields (scope, name, isEditable, deprecated) rejected by /rest/api/3/workflows/update
      const cleanStatuses = (wfBody?.statuses ?? []).map((s) => ({
        ...(s.id ? { id: s.id } : {}),
        name: s.name ?? '',
        description: typeof s.description === 'string' ? s.description : '',
        statusCategory: s.statusCategory ?? 'TODO',
        statusReference: s.statusReference ?? s.id ?? '',
      }));
      const cleanWorkflowStatuses = (wf.statuses ?? []).map((s) => ({
        statusReference: s.statusReference,
        ...(s.layout ? { layout: s.layout } : {}),
        ...(s.properties ? { properties: s.properties } : {}),
      }));

      const updateRes = await this.requestUser(route`/rest/api/3/workflows/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          statuses: cleanStatuses,
          workflows: [
            {
              id: wf.id,
              version: wf.version,
              ...(typeof wf.description === 'string' ? { description: wf.description } : {}),
              ...(wf.startPointLayout ? { startPointLayout: wf.startPointLayout } : {}),
              ...(wf.loopedTransitionContainerLayout
                ? { loopedTransitionContainerLayout: wf.loopedTransitionContainerLayout }
                : {}),
              statuses: cleanWorkflowStatuses,
              transitions: updatedTransitions,
            },
          ],
        }),
      });

      if (updateRes.status === 401 || updateRes.status === 403) {
        return {
          mode: 'FALLBACK_DRIFT_ONLY',
          workflowName: wf.name,
          transitionName: transitionNames,
          message:
            'Non-admin user: Jira blocked workflow update (HTTP 403). Real-time drift alarms (DRIFT_DETECTED) remain active.',
          checkedAtIso,
        };
      }

      if (!updateRes.ok) {
        const errSnippet = (await updateRes.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
        return {
          mode: 'MANUAL_REQUIRED',
          workflowName: wf.name,
          transitionName: transitionNames,
          message: `Jira rejected automated validator attachment on "${wf.name}" (HTTP ${updateRes.status}${errSnippet ? `: ${errSnippet}` : ''}). Attach "RightsWindow Campaign Clearance Gate" manually; real-time drift alarms remain active.`,
          checkedAtIso,
        };
      }

      return {
        mode: 'AUTO_WIRED',
        workflowName: wf.name,
        transitionName: transitionNames,
        message: `Auto-wired RightsWindow Clearance Gate (rw-clearance-gate) onto "${wf.name}" -> "${transitionNames}".`,
        checkedAtIso,
      };
    } catch (err) {
      if (isNeedsAuthenticationError(err)) throw err;
      return {
        mode: 'FALLBACK_DRIFT_ONLY',
        message:
          'Workflow auto-wiring fell back to real-time drift alarms (DRIFT_DETECTED). Attach "RightsWindow Campaign Clearance Gate" manually if you have Jira Admin rights.',
        checkedAtIso,
      };
    }
  }

  // ---- Clearance Entity Property Projection -------------------------------

  async projectClearanceProperty(
    issueKey: string,
    campaignId: Id,
    launch: CampaignLaunch,
    evaluation: LaunchClearanceEvaluation,
    options?: { useAppContext?: boolean },
  ): Promise<{ ok: boolean; status: number }> {
    const payload = buildClearancePropertyPayload(campaignId, launch, evaluation);
    const url = route`/rest/api/3/issue/${issueKey}/properties/${CLEARANCE_PROPERTY_KEY}`;
    const init: RequestInit = {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    };

    const res = options?.useAppContext
      ? await this.requestApp(url, init)
      : await this.requestUser(url, init);
    return { ok: res.ok, status: res.status };
  }

  async readClearanceProperty(
    issueKey: string,
    options?: { useAppContext?: boolean },
  ): Promise<ClearanceIssuePropertyPayload | null> {
    const url = route`/rest/api/3/issue/${issueKey}/properties/${CLEARANCE_PROPERTY_KEY}`;
    const res = options?.useAppContext
      ? await this.requestApp(url)
      : await this.requestUser(url);
    if (!res.ok) return null;
    const body = await safeJson<{ value?: ClearanceIssuePropertyPayload }>(res);
    return body?.value ?? null;
  }

  async deleteClearanceProperty(issueKey: string): Promise<{ ok: boolean; status: number }> {
    const res = await this.requestUser(
      route`/rest/api/3/issue/${issueKey}/properties/${CLEARANCE_PROPERTY_KEY}`,
      { method: 'DELETE' },
    );
    return { ok: res.ok || res.status === 404, status: res.status };
  }

  // ---- Deterministic ADF Clearance Receipt Comments -----------------------

  async postClearanceReceiptComment(
    input: ClearanceReceiptInput,
  ): Promise<{ ok: boolean; commentId?: string; status: number }> {
    const issueKey = input.launch.jiraIssueKey;
    if (!issueKey || !isValidIssueKey(issueKey)) {
      return { ok: false, status: 400 };
    }

    const adfBody = buildClearanceReceiptAdf(input);
    const res = await this.requestUser(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        body: adfBody,
        properties: [
          {
            key: RECEIPT_PROPERTY_KEY,
            value: {
              app: 'rightswindow',
              campaignId: input.campaignId,
              launchId: input.launch.id,
              eventLabel: input.eventLabel,
              certificateHash: input.evaluation.certificate.digestSha256,
              snapshotRevision: input.evaluation.certificate.snapshotRevision,
            },
          },
        ],
      }),
    });

    if (!res.ok) {
      return { ok: false, status: res.status };
    }
    const body = await safeJson<{ id?: string }>(res);
    return { ok: true, commentId: body?.id, status: res.status };
  }

  // ---- Due Date Sync ------------------------------------------------------

  async updateIssueDueDate(
    issueKey: string,
    dueDateIso: string,
  ): Promise<{ ok: boolean; status: number }> {
    const res = await this.requestUser(route`/rest/api/3/issue/${issueKey}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ fields: { duedate: dueDateIso } }),
    });
    return { ok: res.ok, status: res.status };
  }

  // ---- Receipt-Safe Delete or Unbind (<4s parallel reset) -----------------

  /**
   * Deletes `[RightsWindow Example]` issues when they have ZERO human comments
   * (0 comments OR ONLY RightsWindow's own `com.rightswindow.receipt` comments).
   * Preserves ANY issue that has a non-receipt human comment or is not an
   * example issue — stripping only its `com.rightswindow.clearance` property.
   */
  async deleteOrUnbindIssues(
    snapshot: CampaignSnapshot,
  ): Promise<DeleteOrUnbindResult> {
    const deletedIssueKeys: string[] = [];
    const unboundIssueKeys: string[] = [];
    const skippedIssueKeys: string[] = [];

    const boundLaunches = snapshot.launches.filter(
      (l): l is CampaignLaunch & { jiraIssueKey: string } =>
        typeof l.jiraIssueKey === 'string' && isValidIssueKey(l.jiraIssueKey),
    );

    await Promise.all(
      boundLaunches.map(async (launch) => {
        const issueKey = launch.jiraIssueKey;
        try {
          if (!snapshot.isExample) {
            const unbind = await this.deleteClearanceProperty(issueKey);
            if (unbind.ok) {
              unboundIssueKeys.push(issueKey);
            } else {
              skippedIssueKeys.push(issueKey);
            }
            return;
          }

          // Inspect issue summary, labels, and comments with properties expanded
          const issueRes = await this.requestUser(
            route`/rest/api/3/issue/${issueKey}?fields=summary,labels`,
          );
          if (issueRes.status === 404 || issueRes.status === 403 || !issueRes.ok) {
            skippedIssueKeys.push(issueKey);
            return;
          }

          const issueBody = await safeJson<{
            fields?: { summary?: string; labels?: string[] };
          }>(issueRes);

          const summary = issueBody?.fields?.summary ?? '';
          const labels = issueBody?.fields?.labels ?? [];
          const isExampleIssue =
            summary.startsWith(EXAMPLE_ISSUE_PREFIX) || labels.includes(EXAMPLE_ISSUE_LABEL);

          if (!isExampleIssue) {
            await this.deleteClearanceProperty(issueKey);
            unboundIssueKeys.push(issueKey);
            return;
          }

          const commentsRes = await this.requestUser(
            route`/rest/api/3/issue/${issueKey}/comment?expand=properties&maxResults=100`,
          );
          if (!commentsRes.ok) {
            // Fail-safe: if comments cannot be verified, preserve the issue and only unbind!
            await this.deleteClearanceProperty(issueKey);
            unboundIssueKeys.push(issueKey);
            return;
          }

          const commentsBody = await safeJson<{ comments?: JiraCommentRecord[] }>(commentsRes);
          const comments = commentsBody?.comments ?? [];
          const hasHumanComment = comments.some((c) => !isRightsWindowReceiptComment(c));

          if (hasHumanComment) {
            await this.deleteClearanceProperty(issueKey);
            unboundIssueKeys.push(issueKey);
            return;
          }

          // Safe to delete: [RightsWindow Example] issue with 0 human comments
          const delRes = await this.requestUser(route`/rest/api/3/issue/${issueKey}`, {
            method: 'DELETE',
          });
          if (delRes.ok || delRes.status === 204 || delRes.status === 404) {
            deletedIssueKeys.push(issueKey);
          } else {
            await this.deleteClearanceProperty(issueKey);
            unboundIssueKeys.push(issueKey);
          }
        } catch (err) {
          if (isNeedsAuthenticationError(err)) throw err;
          skippedIssueKeys.push(issueKey);
        }
      }),
    );

    deletedIssueKeys.sort();
    unboundIssueKeys.sort();
    skippedIssueKeys.sort();

    return { deletedIssueKeys, unboundIssueKeys, skippedIssueKeys };
  }

  // ---- asApp() JQL Index & Background Property Sync -----------------------

  async syncJqlIndexAsApp(
    store: RightsStore,
    snapshot: CampaignSnapshot,
    clearanceSummary: CampaignClearanceSummary,
  ): Promise<void> {
    const blockedIssueKeys: string[] = [];
    const byAssetId: Record<string, string[]> = {};

    const issueKeyByLaunchId = new Map<Id, string>();
    for (const launch of snapshot.launches) {
      if (launch.jiraIssueKey && isValidIssueKey(launch.jiraIssueKey)) {
        issueKeyByLaunchId.set(launch.id, launch.jiraIssueKey);
      }
    }

    for (const [launchId, evaluation] of Object.entries(clearanceSummary.launchEvaluations)) {
      const issueKey = issueKeyByLaunchId.get(launchId);
      if (!issueKey) continue;
      if (!evaluation.isCleared) {
        blockedIssueKeys.push(issueKey);
      }
    }

    for (const [assetId, usage] of Object.entries(clearanceSummary.assetUsageIndex)) {
      const keys = new Set<string>();
      for (const launchId of usage.launchIds) {
        const issueKey = issueKeyByLaunchId.get(launchId);
        if (issueKey) keys.add(issueKey);
      }
      if (keys.size > 0) {
        byAssetId[assetId] = Array.from(keys).sort();
      }
    }

    await store.syncJqlProjectionForCampaign(snapshot.campaignId, {
      blockedIssueKeys: Array.from(new Set(blockedIssueKeys)).sort(),
      byAssetId,
    });
  }
}
