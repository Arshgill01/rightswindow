import { NeedsAuthenticationError, type APIResponse, type RequestInit, type Route } from '@forge/api';
import type { JiraCommentRecord, JiraTransport } from '../../../src/services/jiraAdapter';

export interface MockJiraProject {
  id: string;
  key: string;
  name: string;
  style: 'classic' | 'next-gen';
  projectTypeKey: 'business' | 'software';
  archived?: boolean;
  deleted?: boolean;
  issueTypes: Array<{ id: string; name: string; subtask?: boolean; supportsDueDate?: boolean }>;
  workflowName?: string;
  workflowEditable?: boolean;
  workflowAlreadyWired?: boolean;
}

export interface MockJiraIssue {
  id: string;
  key: string;
  projectKey: string;
  summary: string;
  statusName: string;
  statusCategoryKey: string;
  dueDate: string | null;
  labels: string[];
  properties: Record<string, unknown>;
  comments: JiraCommentRecord[];
}

export interface RecordedJiraCall {
  context: 'asUser' | 'asApp';
  method: string;
  path: string;
  body?: unknown;
}

function makeResponse(status: number, body?: unknown): APIResponse {
  const ok = status >= 200 && status < 300;
  const serialized = body === undefined ? '' : JSON.stringify(body);
  const headersMap = new Map<string, string>([['content-type', 'application/json']]);
  return {
    ok,
    status,
    statusText: ok ? 'OK' : `HTTP_${status}`,
    headers: {
      append: (n, v) => headersMap.set(n.toLowerCase(), v),
      delete: (n) => headersMap.delete(n.toLowerCase()),
      get: (n) => headersMap.get(n.toLowerCase()) ?? null,
      has: (n) => headersMap.has(n.toLowerCase()),
      set: (n, v) => headersMap.set(n.toLowerCase(), v),
      forEach: (cb) => headersMap.forEach((v, k) => cb(v, k)),
    },
    async json() {
      return serialized ? JSON.parse(serialized) : {};
    },
    async text() {
      return serialized;
    },
    async arrayBuffer() {
      return Buffer.from(serialized, 'utf8').buffer;
    },
  };
}

function routeToString(url: Route | string): string {
  if (typeof url === 'string') return url;
  const r = url as unknown as { value?: string };
  if (typeof r.value === 'string') return r.value;
  return String(url);
}

/**
 * Full-fidelity mock Jira Cloud REST v3 transport for backend integration,
 * security, auto-wired workflow gate, receipt-safe reset, and REST call-count
 * tests.
 */
export class MockJiraTransport implements JiraTransport {
  currentUser = {
    accountId: 'acc-marketing-lead',
    displayName: 'Maya Chen',
    avatarUrls: { '48x48': 'https://example.invalid/avatar.png' },
  };

  projects = new Map<string, MockJiraProject>();
  issues = new Map<string, MockJiraIssue>();
  forbiddenIssueKeys = new Set<string>();
  isJiraAdmin = true;
  failBulkCreate = false;
  simulateJql400OnForbidden = false;
  needsAuth = false;
  attachedValidators: Array<{ workflowName: string; transitionName: string; ruleKey: string; parameters?: Record<string, string> }> = [];
  calls: RecordedJiraCall[] = [];

  private nextIssueNumByProject = new Map<string, number>();
  private nextCommentId = 1;

  constructor() {
    this.addProject({
      id: '10001',
      key: 'MKT',
      name: 'Global Marketing Campaigns',
      style: 'classic',
      projectTypeKey: 'business',
      issueTypes: [{ id: '10100', name: 'Task', supportsDueDate: true }],
      workflowName: 'MKT-Campaign-Workflow',
      workflowEditable: true,
    });
  }

  addProject(proj: MockJiraProject): void {
    this.projects.set(proj.key, proj);
    if (!this.nextIssueNumByProject.has(proj.key)) {
      this.nextIssueNumByProject.set(proj.key, 101);
    }
  }

  addIssue(issue: MockJiraIssue): void {
    this.issues.set(issue.key, issue);
  }

  clearCalls(): void {
    this.calls = [];
  }

  async requestAsUser(url: Route, init?: RequestInit): Promise<APIResponse> {
    if (this.needsAuth) {
      throw new NeedsAuthenticationError('NEEDS_AUTHENTICATION_ERR: User consent required', 'jira');
    }
    return this.handle('asUser', routeToString(url), init);
  }

  async requestAsApp(url: Route, init?: RequestInit): Promise<APIResponse> {
    return this.handle('asApp', routeToString(url), init);
  }

  private createIssueInternal(fields: Record<string, unknown>): MockJiraIssue {
    const projectKey = (fields.project as { key?: string })?.key ?? 'MKT';
    const nextNum = this.nextIssueNumByProject.get(projectKey) ?? 101;
    this.nextIssueNumByProject.set(projectKey, nextNum + 1);
    const key = `${projectKey}-${nextNum}`;
    const issue: MockJiraIssue = {
      id: String(20000 + nextNum),
      key,
      projectKey,
      summary: String(fields.summary ?? key),
      statusName: 'In Review',
      statusCategoryKey: 'indeterminate',
      dueDate: typeof fields.duedate === 'string' ? fields.duedate : null,
      labels: Array.isArray(fields.labels) ? (fields.labels as string[]) : [],
      properties: {},
      comments: [],
    };
    this.issues.set(key, issue);
    return issue;
  }

  private async handle(
    context: 'asUser' | 'asApp',
    rawPath: string,
    init?: RequestInit,
  ): Promise<APIResponse> {
    const method = (init?.method ?? 'GET').toUpperCase();
    const parsedBody =
      typeof init?.body === 'string' && init.body.length > 0 ? JSON.parse(init.body) : undefined;
    this.calls.push({ context, method, path: rawPath, body: parsedBody });

    const [pathOnly, queryString = ''] = rawPath.split('?');
    const params = new URLSearchParams(queryString);

    // 1. /rest/api/3/myself
    if (pathOnly === '/rest/api/3/myself' && method === 'GET') {
      return makeResponse(200, this.currentUser);
    }

    // 2. /rest/api/3/project/search
    if (pathOnly === '/rest/api/3/project/search' && method === 'GET') {
      return makeResponse(200, {
        values: Array.from(this.projects.values()).map((p) => ({
          id: p.id,
          key: p.key,
          name: p.name,
          style: p.style,
          projectTypeKey: p.projectTypeKey,
          archived: p.archived ?? false,
          deleted: p.deleted ?? false,
        })),
      });
    }

    // 3. /rest/api/3/project/{key}
    const projMatch = pathOnly.match(/^\/rest\/api\/3\/project\/([^/]+)$/);
    if (projMatch && method === 'GET') {
      const proj = this.projects.get(decodeURIComponent(projMatch[1]));
      if (!proj) return makeResponse(404, { errorMessages: ['Project not found'] });
      return makeResponse(200, {
        id: proj.id,
        key: proj.key,
        name: proj.name,
        style: proj.style,
        projectTypeKey: proj.projectTypeKey,
      });
    }

    // 4. /rest/api/3/issue/createmeta/{key}/issuetypes/{typeId}
    const fieldsMatch = pathOnly.match(
      /^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes\/([^/]+)$/,
    );
    if (fieldsMatch && method === 'GET') {
      const proj = this.projects.get(decodeURIComponent(fieldsMatch[1]));
      const typeId = decodeURIComponent(fieldsMatch[2]);
      const it = proj?.issueTypes.find((t) => t.id === typeId);
      const fields = [{ fieldId: 'summary' }];
      if (it?.supportsDueDate !== false) fields.push({ fieldId: 'duedate' });
      return makeResponse(200, { fields });
    }

    // 5. /rest/api/3/issue/createmeta/{key}/issuetypes
    const typesMatch = pathOnly.match(/^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes$/);
    if (typesMatch && method === 'GET') {
      const proj = this.projects.get(decodeURIComponent(typesMatch[1]));
      if (!proj) return makeResponse(404, {});
      return makeResponse(200, { issueTypes: proj.issueTypes });
    }

    // 6. /rest/api/3/workflowscheme/project
    if (pathOnly === '/rest/api/3/workflowscheme/project' && method === 'GET') {
      if (!this.isJiraAdmin) {
        return makeResponse(403, { errorMessages: ['Admin permission required'] });
      }
      const projectId = params.get('projectId');
      const proj = Array.from(this.projects.values()).find((p) => p.id === projectId);
      if (!proj) return makeResponse(404, {});
      return makeResponse(200, {
        values: [
          {
            workflowScheme: {
              id: 500,
              name: `${proj.key} Scheme`,
              defaultWorkflow: proj.workflowName ?? 'jira',
            },
          },
        ],
      });
    }

    // 7. /rest/api/3/workflows (read — supports both projectAndIssueTypes & workflowNames)
    if (pathOnly === '/rest/api/3/workflows' && method === 'POST') {
      if (!this.isJiraAdmin) {
        return makeResponse(403, { errorMessages: ['Admin permission required'] });
      }
      const pairs = (parsedBody?.projectAndIssueTypes as Array<{ projectId?: string; issueTypeId?: string }>) ?? [];
      const names = (parsedBody?.workflowNames as string[]) ?? [];
      const proj = pairs[0]?.projectId
        ? Array.from(this.projects.values()).find((p) => p.id === pairs[0].projectId)
        : Array.from(this.projects.values()).find((p) => p.workflowName === names[0]);
      const wfName = proj?.workflowName ?? names[0] ?? 'jira';
      const alreadyWired =
        proj?.workflowAlreadyWired === true ||
        this.attachedValidators.some((v) => v.workflowName === wfName);
      return makeResponse(200, {
        statuses: [
          { id: 'st-1', statusReference: 'ref-review', name: 'In Review', statusCategory: 'IN_PROGRESS', scope: { type: 'GLOBAL' } },
          { id: 'st-2', statusReference: 'ref-launch', name: 'Live / Launched', statusCategory: 'DONE', scope: { type: 'GLOBAL' } },
        ],
        workflows: [
          {
            id: `wf-${wfName}`,
            name: wfName,
            isEditable: proj?.workflowEditable ?? wfName !== 'jira',
            version: { versionNumber: 1, id: 'v1' },
            statuses: [
              { statusReference: 'ref-review', deprecated: false, name: 'In Review', statusCategory: 'IN_PROGRESS' },
              { statusReference: 'ref-launch', deprecated: false, name: 'Live / Launched', statusCategory: 'DONE' },
            ],
            transitions: [
              {
                id: 'tr-1',
                name: 'Approve Launch',
                toStatusReference: 'ref-launch',
                type: 'DIRECTED',
                validators: alreadyWired
                  ? [
                      {
                        ruleKey: 'forge:expression-validator',
                        parameters: {
                          key: 'ari:cloud:ecosystem::extension/d5449982-8f49-4701-801b-8834c0311467/dev/static/rw-clearance-gate',
                          config: '{}',
                          id: 'existing-val-1',
                          disabled: 'false',
                          tag: '',
                        },
                      },
                    ]
                  : [],
              },
            ],
          },
        ],
      });
    }

    // 7b. /rest/api/3/workflows/capabilities
    if (pathOnly === '/rest/api/3/workflows/capabilities' && method === 'GET') {
      return makeResponse(200, {
        forgeRules: [
          {
            id: 'ari:cloud:ecosystem::extension/d5449982-8f49-4701-801b-8834c0311467/dev-env/static/rw-clearance-gate',
            name: 'RightsWindow Campaign Clearance Gate',
            ruleKey: 'forge:expression-validator',
            ruleType: 'Validator',
          },
        ],
      });
    }

    // 8. /rest/api/3/workflows/update
    if (pathOnly === '/rest/api/3/workflows/update' && method === 'POST') {
      if (!this.isJiraAdmin) {
        return makeResponse(403, { errorMessages: ['Admin permission required'] });
      }
      const wfs = (parsedBody?.workflows as Array<{
        id: string;
        transitions?: Array<{
          name: string;
          validators?: Array<{ ruleKey: string; parameters?: Record<string, string> }>;
        }>;
      }>) ?? [];
      for (const wf of wfs) {
        const wfName = wf.id.replace(/^wf-/, '');
        for (const tr of wf.transitions ?? []) {
          for (const v of tr.validators ?? []) {
            this.attachedValidators.push({
              workflowName: wfName,
              transitionName: tr.name,
              ruleKey: v.ruleKey,
              parameters: v.parameters,
            });
          }
        }
      }
      return makeResponse(200, { workflows: wfs });
    }

    // 9. /rest/api/3/issue/bulk
    if (pathOnly === '/rest/api/3/issue/bulk' && method === 'POST') {
      if (this.failBulkCreate) {
        return makeResponse(400, { errorMessages: ['Bulk create disabled in test'] });
      }
      const updates = (parsedBody?.issueUpdates as Array<{ fields: Record<string, unknown> }>) ?? [];
      const created = updates.map((u) => {
        const issue = this.createIssueInternal(u.fields);
        return { id: issue.id, key: issue.key };
      });
      return makeResponse(201, { issues: created, errors: [] });
    }

    // 10. /rest/api/3/issue (single create)
    if (pathOnly === '/rest/api/3/issue' && method === 'POST') {
      const issue = this.createIssueInternal(
        (parsedBody?.fields as Record<string, unknown>) ?? {},
      );
      return makeResponse(201, { id: issue.id, key: issue.key });
    }

    // 11. /rest/api/3/search/jql
    if (pathOnly === '/rest/api/3/search/jql' && method === 'POST') {
      const jql = String(parsedBody?.jql ?? '');
      const keyInMatch = jql.match(/key in \(([^)]+)\)/i);
      if (keyInMatch) {
        const requested = keyInMatch[1].split(',').map((k) => k.trim());
        if (
          this.simulateJql400OnForbidden &&
          requested.some((k) => this.forbiddenIssueKeys.has(k) || !this.issues.has(k))
        ) {
          return makeResponse(400, { errorMessages: ['Issue does not exist or permission denied'] });
        }
        const visible = requested
          .filter((k) => !(context === 'asUser' && this.forbiddenIssueKeys.has(k)))
          .map((k) => this.issues.get(k))
          .filter((i): i is MockJiraIssue => Boolean(i));
        return makeResponse(200, {
          issues: visible.map((i) => ({
            id: i.id,
            key: i.key,
            fields: {
              summary: i.summary,
              duedate: i.dueDate,
              project: { key: i.projectKey },
              status: { name: i.statusName, statusCategory: { key: i.statusCategoryKey } },
            },
          })),
        });
      }

      // Generic search
      const visible = Array.from(this.issues.values()).filter((i) => {
        if (context === 'asUser' && this.forbiddenIssueKeys.has(i.key)) return false;
        const projMatchJql = jql.match(/project = "([^"]+)"/i);
        if (projMatchJql && i.projectKey !== projMatchJql[1]) return false;
        const sumMatch = jql.match(/summary ~ "([^"]+)"/i);
        if (sumMatch && !i.summary.toLowerCase().includes(sumMatch[1].toLowerCase())) return false;
        const eqKey = jql.match(/key = ([A-Z0-9_-]+)/i);
        if (eqKey && i.key !== eqKey[1]) return false;
        return true;
      });
      return makeResponse(200, {
        issues: visible.map((i) => ({
          id: i.id,
          key: i.key,
          fields: {
            summary: i.summary,
            duedate: i.dueDate,
            project: { key: i.projectKey },
            status: { name: i.statusName, statusCategory: { key: i.statusCategoryKey } },
          },
        })),
      });
    }

    // 12. /rest/api/3/issue/{key}/properties/{propKey}
    const propMatch = pathOnly.match(/^\/rest\/api\/3\/issue\/([^/]+)\/properties\/([^/]+)$/);
    if (propMatch) {
      const issueKey = decodeURIComponent(propMatch[1]);
      const propKey = decodeURIComponent(propMatch[2]);
      if (context === 'asUser' && this.forbiddenIssueKeys.has(issueKey)) {
        return makeResponse(403, { errorMessages: ['Forbidden'] });
      }
      const issue = this.issues.get(issueKey);
      if (!issue) return makeResponse(404, { errorMessages: ['Issue not found'] });

      if (method === 'PUT') {
        issue.properties[propKey] = parsedBody;
        return makeResponse(200, {});
      }
      if (method === 'GET') {
        if (!(propKey in issue.properties)) return makeResponse(404, {});
        return makeResponse(200, { key: propKey, value: issue.properties[propKey] });
      }
      if (method === 'DELETE') {
        delete issue.properties[propKey];
        return makeResponse(204);
      }
    }

    // 13. /rest/api/3/issue/{key}/comment
    const commentMatch = pathOnly.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/);
    if (commentMatch) {
      const issueKey = decodeURIComponent(commentMatch[1]);
      if (context === 'asUser' && this.forbiddenIssueKeys.has(issueKey)) {
        return makeResponse(403, { errorMessages: ['Forbidden'] });
      }
      const issue = this.issues.get(issueKey);
      if (!issue) return makeResponse(404, {});

      if (method === 'GET') {
        return makeResponse(200, { comments: issue.comments });
      }
      if (method === 'POST') {
        const id = String(this.nextCommentId++);
        const comment: JiraCommentRecord = {
          id,
          body: parsedBody?.body,
          properties: parsedBody?.properties,
        };
        issue.comments.push(comment);
        return makeResponse(201, { id });
      }
    }

    // 14. /rest/api/3/issue/{key}
    const issueMatch = pathOnly.match(/^\/rest\/api\/3\/issue\/([^/]+)$/);
    if (issueMatch) {
      const issueKey = decodeURIComponent(issueMatch[1]);
      if (context === 'asUser' && this.forbiddenIssueKeys.has(issueKey)) {
        return makeResponse(403, { errorMessages: ['Forbidden'] });
      }
      const issue = this.issues.get(issueKey);
      if (!issue) return makeResponse(404, { errorMessages: ['Not found'] });

      if (method === 'GET') {
        return makeResponse(200, {
          id: issue.id,
          key: issue.key,
          fields: {
            summary: issue.summary,
            duedate: issue.dueDate,
            labels: issue.labels,
            project: { key: issue.projectKey },
            status: { name: issue.statusName, statusCategory: { key: issue.statusCategoryKey } },
          },
        });
      }
      if (method === 'PUT') {
        const fields = (parsedBody?.fields as Record<string, unknown>) ?? {};
        if ('duedate' in fields) {
          issue.dueDate = typeof fields.duedate === 'string' ? fields.duedate : null;
        }
        return makeResponse(204);
      }
      if (method === 'DELETE') {
        this.issues.delete(issueKey);
        return makeResponse(204);
      }
    }

    return makeResponse(404, { errorMessages: [`Unhandled mock Jira route: ${method} ${rawPath}`] });
  }
}
