import { randomUUID } from 'node:crypto';
import {
  addDaysToIsoDate,
  appendAuditEvent,
  applyAssetSwapsToSnapshot,
  applyDateSlipToSnapshot,
  auditRightsRider as runAuditRightsRider,
  buildAuditEvent,
  cloneCampaignSnapshot,
  compareIsoDates,
  computeMinCostSwap as runComputeMinCostSwap,
  computeSnapshotStamp,
  createPresetCampaign,
  diffDaysIso,
  evaluateCampaignClearance,
  evaluateLaunchClearance,
  GENESIS_PREVIOUS_HASH,
  isChannel,
  isTerritory,
  isValidIsoDate,
  simulateDateSlip as runSimulateDateSlip,
  simulateRevocation as runSimulateRevocation,
  verifyAuditChain as runVerifyAuditChain,
  type AssetSwapSpec,
  type AuditEventDelta,
  type AuditEventRecord,
  type BuildAuditEventParams,
  type CampaignClearanceSummary,
  type CampaignLaunch,
  type CampaignSnapshot,
  type Id,
  type LaunchClearanceEvaluation,
  type LedgerVerificationResult,
  type MinCostSwapPlan,
  type RevocationSimulationResult,
  type RightsRiderAuditResult,
  type SlipSimulationResult,
  type StagedRemediationDraft,
  type TerritoryCarveOutSlice,
} from '../domain/rightswindow';
import type {
  ApplyAssetSwapRequest,
  ApplyStagedDraftRequest,
  AuditLedgerResponse,
  AuditRightsRiderRequest,
  BindJiraIssueRequest,
  BootstrapResponse,
  CampaignHeadStatusResponse,
  CampaignSummary,
  CampaignViewPayload,
  CompatibleProjectsResponse,
  ComputeMinCostSwapRequest,
  CurrentUserInfo,
  EvaluateLaunchRequest,
  ExportClearancePacketRequest,
  ExportClearancePacketResponse,
  GetBootstrapRequest,
  GetCampaignStateRequest,
  GetReplayFrameRequest,
  JiraIssueLiveStatus,
  JiraSearchCandidate,
  ListCompatibleProjectsRequest,
  McpToolKey,
  McpToolTestResult,
  PrimeUserConsentResponse,
  RecordReleaseVerificationRequest,
  ReplayFramePayload,
  ResetDemoSiteRequest,
  ResetDemoSiteResponse,
  SeedPresetCampaignRequest,
  SeedPresetCampaignResponse,
  SimulateDateSlipRequest,
  SimulateRevocationRequest,
  StageRemediationDraftRequest,
  TestMcpToolRequest,
  UnbindJiraIssueRequest,
  UpdateLaunchDatesRequest,
} from '../handlers/resolverContract';
import {
  computeRequestHash,
  computeTopologyHash,
  RightsStore,
  type LoadedCampaignRecord,
  type RwOutboxEntity,
  type StoredDraftRecord,
} from '../storage/rightsStore';
import { isNeedsAuthenticationError, RightsServiceError } from './authErrors';
import {
  APP_ARI,
  JiraAdapter,
  MCP_ENDPOINT_URL,
} from './jiraAdapter';
import {
  buildRedactionContext,
  redactAuditEvents,
  redactCampaignViewPayload,
  redactLaunchEvaluation,
  redactMinCostSwapPlan,
  redactReplayFramePayload,
  redactRevocationSimulation,
  redactRiderAuditResult,
  redactSlipSimulation,
  redactStagedDrafts,
  type RedactionContext,
} from './redactionService';

export type McpToolExecutor = (
  toolKey: McpToolKey,
  inputs: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

const OPAQUE_LAUNCH_NOT_FOUND = 'Launch not found or access denied.';
const OPAQUE_ISSUE_NOT_FOUND = 'Issue not found or access denied.';
const FORBIDDEN_PROTO_KEYS = new Set<string>([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

function collectBoundIssueKeys(snapshot: CampaignSnapshot): string[] {
  const keys = new Set<string>();
  for (const launch of snapshot.launches) {
    if (launch.jiraIssueKey) {
      keys.add(launch.jiraIssueKey);
    }
  }
  return Array.from(keys);
}

function buildJqlProjection(
  snapshot: CampaignSnapshot,
  summary: CampaignClearanceSummary,
): { blockedIssueKeys: string[]; byAssetId: Record<string, string[]> } {
  const blockedIssueKeys: string[] = [];
  const byAssetId: Record<string, string[]> = {};
  const issueKeyByLaunchId = new Map<Id, string>();

  for (const l of snapshot.launches) {
    if (l.jiraIssueKey) {
      issueKeyByLaunchId.set(l.id, l.jiraIssueKey);
    }
  }

  for (const [launchId, ev] of Object.entries(summary.launchEvaluations)) {
    const key = issueKeyByLaunchId.get(launchId);
    if (key && !ev.isCleared) {
      blockedIssueKeys.push(key);
    }
  }

  for (const [assetId, usage] of Object.entries(summary.assetUsageIndex)) {
    const keys = new Set<string>();
    for (const launchId of usage.launchIds) {
      const key = issueKeyByLaunchId.get(launchId);
      if (key) keys.add(key);
    }
    if (keys.size > 0) {
      byAssetId[assetId] = Array.from(keys).sort();
    }
  }

  return {
    blockedIssueKeys: Array.from(new Set(blockedIssueKeys)).sort(),
    byAssetId,
  };
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  // Neutralize spreadsheet formula injection including leading whitespace, tab, CR, or LF prefixes
  const safe = /^(?:[\t\r\n=+\-@]|\s+[=+\-@])/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export class RightsCommandService {
  readonly store: RightsStore;
  readonly jira: JiraAdapter;
  private mcpExecutor?: McpToolExecutor;

  constructor(
    store: RightsStore = new RightsStore(),
    jira: JiraAdapter = new JiraAdapter(),
    mcpExecutor?: McpToolExecutor,
  ) {
    this.store = store;
    this.jira = jira;
    this.mcpExecutor = mcpExecutor;
  }

  setMcpExecutor(executor: McpToolExecutor): void {
    this.mcpExecutor = executor;
  }

  // ---- Internal Helpers ---------------------------------------------------

  private async loadRequiredCampaign(campaignId: Id): Promise<LoadedCampaignRecord> {
    if (!campaignId || typeof campaignId !== 'string') {
      throw new RightsServiceError('VALIDATION_ERROR', 'campaignId is required.');
    }
    const loaded = await this.store.loadCampaign(campaignId);
    if (!loaded) {
      throw new RightsServiceError('NOT_FOUND', `Campaign "${campaignId}" not found.`);
    }
    return loaded;
  }

  private requireCommandMetadata(
    commandId: unknown,
    expectedStamp: unknown,
  ): { commandId: string; expectedStamp: string } {
    if (
      typeof commandId !== 'string' ||
      !commandId.trim() ||
      typeof expectedStamp !== 'string' ||
      !expectedStamp.trim()
    ) {
      throw new RightsServiceError(
        'VALIDATION_ERROR',
        'commandId and expectedStamp are required non-empty strings for mutating commands.',
      );
    }
    return {
      commandId: commandId.trim(),
      expectedStamp: expectedStamp.trim(),
    };
  }

  private buildNextAuditEventFromHead(
    loaded: LoadedCampaignRecord,
    params: Omit<BuildAuditEventParams, 'campaignId' | 'sequence' | 'previousHash'>,
  ): AuditEventRecord {
    const prevCount =
      typeof loaded.head.eventCount === 'number'
        ? loaded.head.eventCount
        : loaded.meta.eventCount;
    const sequence = prevCount + 1;
    const previousHash =
      prevCount > 0 && loaded.head.eventHash
        ? loaded.head.eventHash
        : GENESIS_PREVIOUS_HASH;
    return buildAuditEvent({
      ...params,
      campaignId: loaded.snapshot.campaignId,
      sequence,
      previousHash,
    });
  }

  private async filterAccessibleLaunchIds(
    snapshot: CampaignSnapshot,
    rawIds: readonly string[],
    preloadedLiveIssues: Record<string, JiraIssueLiveStatus>,
  ): Promise<Id[]> {
    const resolved: Id[] = [];
    const seen = new Set<Id>();
    for (const rawId of rawIds) {
      if (typeof rawId !== 'string' || !rawId.trim()) continue;
      try {
        const { launch } = await this.resolveAccessibleLaunch(
          snapshot,
          rawId,
          preloadedLiveIssues,
        );
        if (!seen.has(launch.id)) {
          seen.add(launch.id);
          resolved.push(launch.id);
        }
      } catch (err) {
        if (isNeedsAuthenticationError(err)) throw err;
        // Treat restricted (403) and nonexistent launch IDs identically
      }
    }
    return resolved;
  }

  async resolveDefaultCampaignId(
    requestedCampaignId?: Id,
    issueKeyOrLaunchId?: string,
    projectKey?: string,
  ): Promise<Id | undefined> {
    const index = await this.store.listCampaignIndex();

    if (requestedCampaignId) {
      const needle = requestedCampaignId.trim();
      if (!needle) return undefined;

      // 1. Exact ID match
      const exact = index.find((c) => c.campaignId === needle);
      if (exact) return exact.campaignId;

      const lower = needle.toLowerCase();
      // 2. Case-insensitive exact match on campaignId, presetId, projectKey, or campaign name
      const ciIdOrName = index.find(
        (c) =>
          c.campaignId.toLowerCase() === lower ||
          (c.presetId && c.presetId.toLowerCase() === lower) ||
          c.name.toLowerCase() === lower,
      );
      if (ciIdOrName) return ciIdOrName.campaignId;

      const byProjectMatches = index.filter((c) => c.projectKey.toLowerCase() === lower);
      if (byProjectMatches.length === 1) {
        return byProjectMatches[0].campaignId;
      }
      if (byProjectMatches.length > 1) {
        const heroInProject = byProjectMatches.find(
          (c) => c.campaignId === 'q1-global-launch' || c.presetId === 'q1-global-launch',
        );
        return heroInProject?.campaignId ?? byProjectMatches[0].campaignId;
      }

      // 3. Unambiguous prefix / normalized-slug / friendly-name match (fail closed if 0 or ambiguous)
      if (lower.length >= 2) {
        const prefixMatches = index.filter(
          (c) =>
            c.campaignId.toLowerCase().startsWith(lower) ||
            (c.presetId && c.presetId.toLowerCase().startsWith(lower)) ||
            c.name.toLowerCase().startsWith(lower),
        );
        if (prefixMatches.length === 1) {
          return prefixMatches[0].campaignId;
        }

        const slugNeedle = lower.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        if (slugNeedle.length >= 2) {
          const slugMatches = index.filter(
            (c) =>
              c.campaignId.toLowerCase() === slugNeedle ||
              c.campaignId.toLowerCase().startsWith(slugNeedle) ||
              (c.presetId &&
                (c.presetId.toLowerCase() === slugNeedle ||
                  c.presetId.toLowerCase().startsWith(slugNeedle))) ||
              c.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-|-$/g, '')
                .includes(slugNeedle),
          );
          if (slugMatches.length === 1) {
            return slugMatches[0].campaignId;
          }
        }

        const containsMatches = index.filter(
          (c) =>
            c.name.toLowerCase().includes(lower) ||
            c.campaignId.toLowerCase().includes(lower),
        );
        if (containsMatches.length === 1) {
          return containsMatches[0].campaignId;
        }
      }

      // Fallback exact head lookup in case a campaign exists outside index, else fail closed
      const directHead = await this.store.getHead(needle);
      return directHead ? needle : undefined;
    }

    if (issueKeyOrLaunchId) {
      const binding = await this.store.lookupIssueBinding(issueKeyOrLaunchId);
      if (binding) return binding.campaignId;
    }

    if (index.length === 0) return undefined;

    if (projectKey) {
      const byProject = index.find(
        (c) => c.projectKey.toLowerCase() === projectKey.trim().toLowerCase(),
      );
      if (byProject) return byProject.campaignId;
    }

    const hero = index.find((c) => c.campaignId === 'q1-global-launch' || c.presetId === 'q1-global-launch');
    return hero?.campaignId ?? index[0].campaignId;
  }

  private async requireCoordinator(campaignId: Id, user: CurrentUserInfo): Promise<void> {
    const allowed = await this.store.isCoordinator(campaignId, user.accountId);
    if (!allowed) {
      throw new RightsServiceError(
        'FORBIDDEN',
        `Coordinator permission required to modify campaign "${campaignId}".`,
      );
    }
  }

  private findLaunchInSnapshot(
    snapshot: CampaignSnapshot,
    keyOrId: string,
  ): CampaignLaunch | undefined {
    const needle = keyOrId.trim();
    return snapshot.launches.find(
      (l) => l.id === needle || l.launchCode === needle || l.jiraIssueKey === needle,
    );
  }

  /**
   * Zero existence oracle lookup: returns the matched launch ONLY if it exists
   * AND (when bound to a Jira issue) the current user can browse it in Jira.
   * Nonexistent, unbound-mismatch, 403, and 404 all produce the exact same
   * opaque NOT_FOUND error.
   */
  async resolveAccessibleLaunch(
    snapshot: CampaignSnapshot,
    keyOrId: string,
    preloadedLiveIssues?: Record<string, JiraIssueLiveStatus>,
  ): Promise<{ launch: CampaignLaunch; liveStatus?: JiraIssueLiveStatus }> {
    const launch = this.findLaunchInSnapshot(snapshot, keyOrId);
    if (!launch) {
      throw new RightsServiceError('NOT_FOUND', OPAQUE_LAUNCH_NOT_FOUND);
    }
    if (!launch.jiraIssueKey) {
      return { launch };
    }
    const status =
      preloadedLiveIssues?.[launch.jiraIssueKey] ??
      (await this.jira.getSingleIssueLiveStatus(launch.jiraIssueKey));
    if (!status.accessible) {
      throw new RightsServiceError('NOT_FOUND', OPAQUE_LAUNCH_NOT_FOUND);
    }
    return { launch, liveStatus: status };
  }

  private async buildCampaignViewPayload(
    loaded: LoadedCampaignRecord,
    preloadedLiveIssues?: Record<string, JiraIssueLiveStatus>,
  ): Promise<{ payload: CampaignViewPayload; redactionCtx: RedactionContext; rawLiveIssues: Record<string, JiraIssueLiveStatus> }> {
    const boundKeys = collectBoundIssueKeys(loaded.snapshot);
    const liveJiraIssues =
      preloadedLiveIssues ?? (await this.jira.getIssuesLiveStatus(boundKeys));

    const evaluatedAtIso = new Date().toISOString();
    const clearanceSummary = evaluateCampaignClearance(loaded.snapshot);
    const [stagedDrafts, activeDriftAlerts, failedOutboxCount] = await Promise.all([
      this.store.listStagedDrafts(loaded.snapshot.campaignId),
      this.store.listDriftAlerts(loaded.snapshot.campaignId),
      this.store.countFailedOutbox(loaded.snapshot.campaignId),
    ]);

    const rawPayload: CampaignViewPayload = {
      snapshot: loaded.snapshot,
      clearanceSummary,
      liveJiraIssues,
      stagedDrafts,
      headEventHash: loaded.head.eventHash,
      eventCount: loaded.meta.eventCount,
      activeDriftAlerts,
      failedOutboxCount,
      evaluatedAtIso,
    };

    const redactionCtx = buildRedactionContext(loaded.snapshot, liveJiraIssues);
    const payload = redactCampaignViewPayload(rawPayload, redactionCtx);
    return { payload, redactionCtx, rawLiveIssues: liveJiraIssues };
  }

  private async projectAndRecordOutbox(
    snapshot: CampaignSnapshot,
    clearanceSummary: CampaignClearanceSummary,
    outboxItems: RwOutboxEntity[],
    eventLabel: string,
    receiptDetails?: string,
    targetLaunchIds?: Set<Id>,
  ): Promise<void> {
    const launchById = new Map(snapshot.launches.map((l) => [l.id, l]));

    await Promise.all(
      outboxItems.map(async (item) => {
        const launchId = item.payload.launchId;
        const issueKey = item.payload.issueKey;
        if (!launchId || !issueKey) return;
        const launch = launchById.get(launchId);
        const ev = clearanceSummary.launchEvaluations[launchId];
        if (!launch || !ev) return;
        if (targetLaunchIds && !targetLaunchIds.has(launchId)) return;

        try {
          if (item.payload.kind === 'PROJECT_CLEARANCE_PROPERTY') {
            const proj = await this.jira.projectClearanceProperty(
              issueKey,
              snapshot.campaignId,
              launch,
              ev,
            );
            await this.store.updateOutboxStatus(
              snapshot.campaignId,
              item.payload.outboxId,
              proj.ok ? 'SUCCEEDED' : 'FAILED',
              proj.ok ? undefined : `HTTP ${proj.status}`,
            );
          } else if (item.payload.kind === 'POST_RECEIPT_COMMENT') {
            const receipt = await this.jira.postClearanceReceiptComment({
              campaignId: snapshot.campaignId,
              launch,
              evaluation: ev,
              eventLabel,
              details: receiptDetails,
            });
            await this.store.updateOutboxStatus(
              snapshot.campaignId,
              item.payload.outboxId,
              receipt.ok ? 'SUCCEEDED' : 'FAILED',
              receipt.ok ? undefined : `HTTP ${receipt.status}`,
            );
          }
        } catch (err) {
          if (isNeedsAuthenticationError(err)) throw err;
          await this.store.updateOutboxStatus(
            snapshot.campaignId,
            item.payload.outboxId,
            'FAILED',
            err instanceof Error ? err.message : String(err),
          );
        }
      }),
    );
  }

  private createProjectionOutboxItems(
    snapshot: CampaignSnapshot,
    stamp: string,
    targetLaunchIds?: Set<Id>,
    includeReceipts = true,
  ): RwOutboxEntity[] {
    const nowIso = new Date().toISOString();
    const items: RwOutboxEntity[] = [];

    for (const launch of snapshot.launches) {
      if (!launch.jiraIssueKey) continue;
      if (targetLaunchIds && !targetLaunchIds.has(launch.id)) continue;

      items.push({
        stamp,
        status: 'PENDING',
        payload: {
          outboxId: `prop_${launch.id}_${randomUUID().slice(0, 8)}`,
          campaignId: snapshot.campaignId,
          kind: 'PROJECT_CLEARANCE_PROPERTY',
          issueKey: launch.jiraIssueKey,
          launchId: launch.id,
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
          attempts: 0,
        },
      });

      if (includeReceipts) {
        items.push({
          stamp,
          status: 'PENDING',
          payload: {
            outboxId: `rcpt_${launch.id}_${randomUUID().slice(0, 8)}`,
            campaignId: snapshot.campaignId,
            kind: 'POST_RECEIPT_COMMENT',
            issueKey: launch.jiraIssueKey,
            launchId: launch.id,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
            attempts: 0,
          },
        });
      }
    }

    return items;
  }

  // =========================================================================
  // 25 RPC Methods (matching app/src/handlers/resolverContract.ts)
  // =========================================================================

  /**
   * 1. getBootstrap — Strictly LAZY (<2s, <=3 Jira REST calls, 0 project discovery calls!).
   */
  async getBootstrap(req: GetBootstrapRequest = {}): Promise<BootstrapResponse> {
    // Jira REST Call #1: current user identity
    const [currentUser, indexEntries] = await Promise.all([
      this.jira.getCurrentUser(),
      this.store.listCampaignIndex(),
    ]);

    // Pure KVS reads for campaign summary list (0 extra Jira REST calls!)
    const loadedAll = (
      await Promise.all(indexEntries.map((entry) => this.store.loadCampaign(entry.campaignId)))
    ).filter((r): r is LoadedCampaignRecord => Boolean(r));

    const campaigns: CampaignSummary[] = loadedAll.map((rec) => {
      const summary = evaluateCampaignClearance(rec.snapshot);
      return {
        campaignId: rec.snapshot.campaignId,
        name: rec.snapshot.name,
        presetId: rec.snapshot.presetId,
        projectKey: rec.snapshot.projectKey,
        isExample: rec.snapshot.isExample,
        revision: rec.snapshot.revision,
        launchCount: summary.totalLaunchCount,
        clearedLaunchCount: summary.clearedLaunchCount,
        blockedLaunchCount: summary.blockedLaunchCount,
        expiringSoonCount: summary.expiringSoonLaunchCount,
        totalMediaBudgetUsd: summary.totalMediaBudgetUsd,
        mediaAtRiskUsd: summary.mediaAtRiskUsd,
        hasExclusivityClash: summary.hasAnyExclusivityClash,
        headEventHash: rec.head.eventHash,
      };
    });

    // Resolve which campaign to hydrate as active
    let activeLoaded: LoadedCampaignRecord | undefined;
    let matchedBindingLaunchId: Id | undefined;

    if (req.campaignId) {
      activeLoaded = loadedAll.find((r) => r.snapshot.campaignId === req.campaignId);
    } else if (req.issueKey) {
      const binding = await this.store.lookupIssueBinding(req.issueKey);
      if (binding) {
        // Zero existence oracle: verify asUser() Jira browse access BEFORE switching activeCampaign!
        const live = await this.jira.getSingleIssueLiveStatus(req.issueKey);
        if (live.accessible) {
          activeLoaded = loadedAll.find((r) => r.snapshot.campaignId === binding.campaignId);
          matchedBindingLaunchId = binding.launchId;
        }
      }
    }

    if (!activeLoaded && req.projectKey) {
      activeLoaded = loadedAll.find((r) => r.snapshot.projectKey === req.projectKey);
    }
    if (!activeLoaded && loadedAll.length > 0) {
      activeLoaded =
        loadedAll.find((r) => r.snapshot.presetId === 'q1-global-launch') ?? loadedAll[0];
    }

    let activeCampaign: CampaignViewPayload | undefined;
    let boundLaunchForIssue: BootstrapResponse['boundLaunchForIssue'];

    if (activeLoaded) {
      // Jira REST Call #2: batch live issue status for active campaign only (1 call!)
      const { payload, rawLiveIssues } = await this.buildCampaignViewPayload(activeLoaded);
      activeCampaign = payload;

      if (req.issueKey) {
        const launch =
          (matchedBindingLaunchId
            ? activeLoaded.snapshot.launches.find((l) => l.id === matchedBindingLaunchId)
            : undefined) ??
          activeLoaded.snapshot.launches.find((l) => l.jiraIssueKey === req.issueKey);

        // Zero existence oracle: expose boundLaunchForIssue ONLY if caller can browse issueKey!
        if (launch && launch.jiraIssueKey && rawLiveIssues[launch.jiraIssueKey]?.accessible === true) {
          const evaluation = payload.clearanceSummary.launchEvaluations[launch.id];
          if (evaluation) {
            boundLaunchForIssue = {
              campaignId: activeLoaded.snapshot.campaignId,
              launchId: launch.id,
              evaluation,
            };
          }
        }
      }
    }

    return {
      currentUser,
      appAri: APP_ARI,
      mcpEndpointUrl: MCP_ENDPOINT_URL,
      campaigns,
      ...(activeCampaign ? { activeCampaign } : {}),
      ...(boundLaunchForIssue ? { boundLaunchForIssue } : {}),
    };
  }

  /** 2. listCompatibleProjects — Strictly lazy project discovery (called only on Seed modal). */
  async listCompatibleProjects(
    _req: ListCompatibleProjectsRequest = {},
  ): Promise<CompatibleProjectsResponse> {
    return this.jira.discoverCompatibleProjects();
  }

  /** 3. getCampaignState */
  async getCampaignState(req: GetCampaignStateRequest): Promise<CampaignViewPayload> {
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    const { payload } = await this.buildCampaignViewPayload(loaded);
    return payload;
  }

  /** 4. evaluateLaunch */
  async evaluateLaunch(req: EvaluateLaunchRequest): Promise<LaunchClearanceEvaluation> {
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    const boundKeys = collectBoundIssueKeys(loaded.snapshot);
    const liveIssues = await this.jira.getIssuesLiveStatus(boundKeys);
    const { launch } = await this.resolveAccessibleLaunch(
      loaded.snapshot,
      req.launchId,
      liveIssues,
    );
    const evaluation = evaluateLaunchClearance(loaded.snapshot, launch.id);
    const redactionCtx = buildRedactionContext(loaded.snapshot, liveIssues);
    return redactLaunchEvaluation(evaluation, redactionCtx);
  }

  /** 5. simulateDateSlip */
  async simulateDateSlip(req: SimulateDateSlipRequest): Promise<SlipSimulationResult> {
    if (!Number.isInteger(req.slipDays) || Math.abs(req.slipDays) > 3650) {
      throw new RightsServiceError(
        'VALIDATION_ERROR',
        'slipDays must be an integer between -3650 and 3650.',
      );
    }
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    const liveIssues = await this.jira.getIssuesLiveStatus(
      collectBoundIssueKeys(loaded.snapshot),
    );
    const { launch } = await this.resolveAccessibleLaunch(
      loaded.snapshot,
      req.launchId,
      liveIssues,
    );

    const sim = runSimulateDateSlip(loaded.snapshot, {
      launchId: launch.id,
      slipDays: req.slipDays,
      cascadeDependents: req.cascadeDependents ?? true,
      includeSwapPreview: req.includeSwapPreview ?? true,
    });

    const redactionCtx = buildRedactionContext(loaded.snapshot, liveIssues);
    return redactSlipSimulation(sim, redactionCtx);
  }

  /** 6. simulateRevocation */
  async simulateRevocation(req: SimulateRevocationRequest): Promise<RevocationSimulationResult> {
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    const assetExists = loaded.snapshot.assets.some((a) => a.id === req.assetId);
    if (!assetExists) {
      throw new RightsServiceError(
        'NOT_FOUND',
        `Asset "${req.assetId}" not found in campaign "${req.campaignId}".`,
      );
    }
    const liveIssues = await this.jira.getIssuesLiveStatus(
      collectBoundIssueKeys(loaded.snapshot),
    );
    const sim = runSimulateRevocation(loaded.snapshot, {
      assetId: req.assetId,
      revokedTerritories: req.revokedTerritories,
      revokedChannels: req.revokedChannels,
      effectiveFromIso: req.effectiveFromIso,
      revokeEntireAsset: req.revokeEntireAsset,
      addedExclusivity: req.addedExclusivity,
      includeSwapPreview: req.includeSwapPreview ?? true,
    });
    const redactionCtx = buildRedactionContext(loaded.snapshot, liveIssues);
    return redactRevocationSimulation(sim, redactionCtx);
  }

  /** 7. computeMinCostSwap */
  async computeMinCostSwap(req: ComputeMinCostSwapRequest): Promise<MinCostSwapPlan> {
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    const liveIssues = await this.jira.getIssuesLiveStatus(
      collectBoundIssueKeys(loaded.snapshot),
    );

    let resolvedSlipOverlay = req.slipOverlay;
    if (req.slipOverlay) {
      const { launch } = await this.resolveAccessibleLaunch(
        loaded.snapshot,
        req.slipOverlay.launchId,
        liveIssues,
      );
      resolvedSlipOverlay = {
        ...req.slipOverlay,
        launchId: launch.id,
      };
    }

    let resolvedTargetLaunchIds: Id[] | undefined;
    if (req.targetLaunchIds && req.targetLaunchIds.length > 0) {
      const accessibleIds = await this.filterAccessibleLaunchIds(
        loaded.snapshot,
        req.targetLaunchIds,
        liveIssues,
      );
      resolvedTargetLaunchIds =
        accessibleIds.length > 0 ? accessibleIds : ['__rw_inaccessible_or_unknown__'];
    }

    const plan = runComputeMinCostSwap(loaded.snapshot, {
      targetLaunchIds: resolvedTargetLaunchIds,
      slipOverlay: resolvedSlipOverlay,
      allowCarveOut: req.allowCarveOut ?? true,
      maxBudgetUsd: req.maxBudgetUsd,
    });

    const redactionCtx = buildRedactionContext(loaded.snapshot, liveIssues);
    return redactMinCostSwapPlan(plan, redactionCtx);
  }

  /** 8. applyAssetSwap */
  async applyAssetSwap(req: ApplyAssetSwapRequest): Promise<CampaignViewPayload> {
    const { commandId, expectedStamp } = this.requireCommandMetadata(
      req.commandId,
      req.expectedStamp,
    );
    if (!req.swaps || req.swaps.length === 0) {
      throw new RightsServiceError('VALIDATION_ERROR', 'At least one asset swap is required.');
    }

    const currentUser = await this.jira.getCurrentUser();
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    await this.requireCoordinator(req.campaignId, currentUser);

    const requestHash = computeRequestHash({
      op: 'applyAssetSwap',
      campaignId: req.campaignId,
      swaps: req.swaps,
      rationale: req.rationale ?? '',
    });
    const idemp = await this.store.checkIdempotentCommand(
      req.campaignId,
      commandId,
      requestHash,
    );
    if (idemp.hit) {
      return this.getCampaignState({ campaignId: req.campaignId });
    }

    // Fail-closed validation: every source & replacement asset must exist and replacement MUST be SIGNED_VERIFIED
    const assetsById = new Map(loaded.snapshot.assets.map((a) => [a.id, a]));
    for (const swap of req.swaps) {
      if (swap.fromAssetId === swap.toAssetId) {
        throw new RightsServiceError(
          'VALIDATION_ERROR',
          `Cannot swap asset "${swap.fromAssetId}" with itself.`,
        );
      }
      const fromAsset = assetsById.get(swap.fromAssetId);
      const toAsset = assetsById.get(swap.toAssetId);
      if (!fromAsset || !toAsset) {
        throw new RightsServiceError(
          'NOT_FOUND',
          `Swap references unknown asset (${swap.fromAssetId} -> ${swap.toAssetId}).`,
        );
      }
      if (toAsset.releaseStatus !== 'SIGNED_VERIFIED') {
        throw new RightsServiceError(
          'GUARD_BLOCKED',
          `Fail-closed: replacement asset "${toAsset.id}" has releaseStatus=${toAsset.releaseStatus} (must be SIGNED_VERIFIED).`,
        );
      }
    }

    const nowIso = new Date().toISOString();
    const swappedClone = applyAssetSwapsToSnapshot(loaded.snapshot, req.swaps);
    const nextDraft: Omit<CampaignSnapshot, 'stamp'> = {
      ...swappedClone,
      revision: loaded.snapshot.revision + 1,
      updatedAtIso: nowIso,
      updatedByAccountId: currentUser.accountId,
    };
    const nextSnapshot: CampaignSnapshot = {
      ...nextDraft,
      stamp: computeSnapshotStamp(nextDraft),
    };

    const swapDesc = req.swaps.map((s) => `${s.fromAssetId} -> ${s.toAssetId}`).join(', ');
    const deltas: AuditEventDelta[] = req.swaps.map((s) => ({
      entityKind: 'ASSET',
      entityId: s.fromAssetId,
      field: 'replacedByAssetId',
      before: s.fromAssetId,
      after: s.toAssetId,
    }));

    const event = this.buildNextAuditEventFromHead(loaded, {
      timestampIso: nowIso,
      actorAccountId: currentUser.accountId,
      actorDisplayName: currentUser.displayName,
      actionType: 'ASSET_SWAPPED',
      summary: `Applied asset swap (${swapDesc})${req.rationale ? `: ${req.rationale}` : ''}.`,
      snapshotRevision: nextSnapshot.revision,
      deltas,
      snapshotAfter: nextSnapshot,
    });

    const clearanceSummary = evaluateCampaignClearance(nextSnapshot, { evaluatedAtIso: nowIso });
    const outboxItems = this.createProjectionOutboxItems(nextSnapshot, nextSnapshot.stamp);

    const committed = await this.store.commitMutationAtomically({
      campaignId: req.campaignId,
      expectedStamp,
      nextSnapshot,
      events: [event],
      command: {
        commandId,
        requestHash,
        resultSummary: { revision: nextSnapshot.revision, swaps: req.swaps },
      },
      outboxItems,
      jqlProjection: buildJqlProjection(nextSnapshot, clearanceSummary),
    });

    await this.projectAndRecordOutbox(
      nextSnapshot,
      clearanceSummary,
      outboxItems,
      `Asset Swap Applied (${swapDesc})`,
      req.rationale,
    );
    await this.jira.syncJqlIndexAsApp(this.store, nextSnapshot, clearanceSummary);

    const { payload } = await this.buildCampaignViewPayload(committed);
    return payload;
  }

  /** 9. auditRightsRider */
  async auditRightsRider(req: AuditRightsRiderRequest): Promise<RightsRiderAuditResult> {
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    const liveIssues = await this.jira.getIssuesLiveStatus(
      collectBoundIssueKeys(loaded.snapshot),
    );

    if (req.launchKeyOrId) {
      await this.resolveAccessibleLaunch(loaded.snapshot, req.launchKeyOrId, liveIssues);
    }

    // Zero existence/financial oracle: validate every SLIP_LAUNCH_DATE target against Jira visibility BEFORE auditing!
    if (Array.isArray(req.amendments)) {
      for (const amendment of req.amendments) {
        if (
          amendment &&
          typeof amendment === 'object' &&
          amendment.kind === 'SLIP_LAUNCH_DATE' &&
          typeof amendment.launchId === 'string' &&
          amendment.launchId.trim()
        ) {
          await this.resolveAccessibleLaunch(loaded.snapshot, amendment.launchId, liveIssues);
        }
      }
    }

    const redactionCtx = buildRedactionContext(loaded.snapshot, liveIssues);
    const result = runAuditRightsRider(loaded.snapshot, {
      riderSourceText: req.riderSourceText,
      amendments: req.amendments,
      launchKeyOrId: req.launchKeyOrId,
      computeRemediation: req.computeRemediation ?? true,
      inaccessibleLaunchIds: redactionCtx.restrictedLaunchIds,
    });

    return redactRiderAuditResult(result, redactionCtx);
  }

  /** 10. recordReleaseVerification */
  async recordReleaseVerification(
    req: RecordReleaseVerificationRequest,
  ): Promise<CampaignViewPayload> {
    const { commandId, expectedStamp } = this.requireCommandMetadata(
      req.commandId,
      req.expectedStamp,
    );
    if (!req.releaseReference?.trim() || !req.signerName?.trim() || !req.signedAtIso?.trim()) {
      throw new RightsServiceError(
        'VALIDATION_ERROR',
        'releaseReference, signerName, and signedAtIso are required.',
      );
    }
    const currentUser = await this.jira.getCurrentUser();
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    await this.requireCoordinator(req.campaignId, currentUser);

    const requestHash = computeRequestHash({
      op: 'recordReleaseVerification',
      campaignId: req.campaignId,
      assetId: req.assetId,
      releaseReference: req.releaseReference,
      signerName: req.signerName,
      signedAtIso: req.signedAtIso,
    });
    const idemp = await this.store.checkIdempotentCommand(
      req.campaignId,
      commandId,
      requestHash,
    );
    if (idemp.hit) {
      return this.getCampaignState({ campaignId: req.campaignId });
    }

    const cloned = cloneCampaignSnapshot(loaded.snapshot);
    const asset = cloned.assets.find((a) => a.id === req.assetId);
    if (!asset) {
      throw new RightsServiceError('NOT_FOUND', `Asset "${req.assetId}" not found.`);
    }

    const prevStatus = asset.releaseStatus;
    const nowIso = new Date().toISOString();
    asset.releaseStatus = 'SIGNED_VERIFIED';
    asset.releaseAttestation = {
      releaseReference: req.releaseReference.trim(),
      signerName: req.signerName.trim(),
      signedAtIso: req.signedAtIso.trim(),
      recordedByAccountId: currentUser.accountId,
      recordedByDisplayName: currentUser.displayName,
      ...(req.notes ? { notes: req.notes.trim() } : {}),
    };

    const nextDraft: Omit<CampaignSnapshot, 'stamp'> = {
      ...cloned,
      revision: loaded.snapshot.revision + 1,
      updatedAtIso: nowIso,
      updatedByAccountId: currentUser.accountId,
    };
    const nextSnapshot: CampaignSnapshot = {
      ...nextDraft,
      stamp: computeSnapshotStamp(nextDraft),
    };

    const event = this.buildNextAuditEventFromHead(loaded, {
      timestampIso: nowIso,
      actorAccountId: currentUser.accountId,
      actorDisplayName: currentUser.displayName,
      actionType: 'RELEASE_VERIFIED',
      summary: `Verified signed release for ${asset.id} (${asset.name}) — ref ${req.releaseReference.trim()} signed by ${req.signerName.trim()}.`,
      snapshotRevision: nextSnapshot.revision,
      deltas: [
        {
          entityKind: 'ASSET',
          entityId: asset.id,
          field: 'releaseStatus',
          before: prevStatus,
          after: 'SIGNED_VERIFIED',
        },
      ],
      snapshotAfter: nextSnapshot,
    });

    const clearanceSummary = evaluateCampaignClearance(nextSnapshot, { evaluatedAtIso: nowIso });
    const outboxItems = this.createProjectionOutboxItems(nextSnapshot, nextSnapshot.stamp);

    const committed = await this.store.commitMutationAtomically({
      campaignId: req.campaignId,
      expectedStamp,
      nextSnapshot,
      events: [event],
      command: {
        commandId,
        requestHash,
        resultSummary: { revision: nextSnapshot.revision, assetId: asset.id },
      },
      outboxItems,
      jqlProjection: buildJqlProjection(nextSnapshot, clearanceSummary),
    });

    await this.projectAndRecordOutbox(
      nextSnapshot,
      clearanceSummary,
      outboxItems,
      `Release Verified (${asset.id})`,
      `Signed by ${req.signerName.trim()} (${req.releaseReference.trim()})`,
    );
    await this.jira.syncJqlIndexAsApp(this.store, nextSnapshot, clearanceSummary);

    const { payload } = await this.buildCampaignViewPayload(committed);
    return payload;
  }

  /** 11. updateLaunchDates */
  async updateLaunchDates(req: UpdateLaunchDatesRequest): Promise<CampaignViewPayload> {
    const { commandId, expectedStamp } = this.requireCommandMetadata(
      req.commandId,
      req.expectedStamp,
    );
    if (!isValidIsoDate(req.windowStartIso) || !isValidIsoDate(req.windowEndIso)) {
      throw new RightsServiceError(
        'VALIDATION_ERROR',
        'windowStartIso and windowEndIso must be valid YYYY-MM-DD dates.',
      );
    }
    if (compareIsoDates(req.windowStartIso, req.windowEndIso) > 0) {
      throw new RightsServiceError(
        'VALIDATION_ERROR',
        `windowStartIso (${req.windowStartIso}) cannot be after windowEndIso (${req.windowEndIso}).`,
      );
    }

    const currentUser = await this.jira.getCurrentUser();
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    await this.requireCoordinator(req.campaignId, currentUser);

    const requestHash = computeRequestHash({
      op: 'updateLaunchDates',
      campaignId: req.campaignId,
      launchId: req.launchId,
      windowStartIso: req.windowStartIso,
      windowEndIso: req.windowEndIso,
      cascadeDependents: req.cascadeDependents ?? true,
    });
    const idemp = await this.store.checkIdempotentCommand(
      req.campaignId,
      commandId,
      requestHash,
    );
    if (idemp.hit) {
      return this.getCampaignState({ campaignId: req.campaignId });
    }

    const targetLaunch = this.findLaunchInSnapshot(loaded.snapshot, req.launchId);
    if (!targetLaunch) {
      throw new RightsServiceError('NOT_FOUND', OPAQUE_LAUNCH_NOT_FOUND);
    }

    const endDeltaDays = diffDaysIso(targetLaunch.windowEndIso, req.windowEndIso);
    const startDeltaDays = diffDaysIso(targetLaunch.windowStartIso, req.windowStartIso);

    let updatedClone: CampaignSnapshot;
    let affectedIds: Id[] = [targetLaunch.id];

    if (req.cascadeDependents !== false && endDeltaDays !== 0 && endDeltaDays === startDeltaDays) {
      const slipped = applyDateSlipToSnapshot(loaded.snapshot, targetLaunch.id, endDeltaDays, true);
      updatedClone = slipped.snapshot;
      affectedIds = slipped.affectedLaunchIds;
    } else {
      updatedClone = cloneCampaignSnapshot(loaded.snapshot);
      const mutableTarget = updatedClone.launches.find((l) => l.id === targetLaunch.id)!;
      mutableTarget.windowStartIso = req.windowStartIso;
      mutableTarget.windowEndIso = req.windowEndIso;

      if (req.cascadeDependents !== false && endDeltaDays !== 0) {
        // Propagate endDeltaDays to downstream dependents
        const slipped = applyDateSlipToSnapshot(loaded.snapshot, targetLaunch.id, endDeltaDays, true);
        affectedIds = slipped.affectedLaunchIds;
        for (const depId of slipped.affectedLaunchIds) {
          if (depId === targetLaunch.id) continue;
          const dep = updatedClone.launches.find((l) => l.id === depId);
          if (dep) {
            dep.windowStartIso = addDaysToIsoDate(dep.windowStartIso, endDeltaDays);
            dep.windowEndIso = addDaysToIsoDate(dep.windowEndIso, endDeltaDays);
          }
        }
      }
    }

    const nowIso = new Date().toISOString();
    const nextDraft: Omit<CampaignSnapshot, 'stamp'> = {
      ...updatedClone,
      revision: loaded.snapshot.revision + 1,
      updatedAtIso: nowIso,
      updatedByAccountId: currentUser.accountId,
    };
    const nextSnapshot: CampaignSnapshot = {
      ...nextDraft,
      stamp: computeSnapshotStamp(nextDraft),
    };

    const deltas: AuditEventDelta[] = affectedIds.map((id) => {
      const before = loaded.snapshot.launches.find((l) => l.id === id);
      const after = nextSnapshot.launches.find((l) => l.id === id);
      return {
        entityKind: 'LAUNCH',
        entityId: id,
        field: 'window',
        before: before ? `${before.windowStartIso}..${before.windowEndIso}` : undefined,
        after: after ? `${after.windowStartIso}..${after.windowEndIso}` : undefined,
      };
    });

    const event = this.buildNextAuditEventFromHead(loaded, {
      timestampIso: nowIso,
      actorAccountId: currentUser.accountId,
      actorDisplayName: currentUser.displayName,
      actionType: 'LAUNCH_DATES_UPDATED',
      summary: `Updated ${targetLaunch.launchCode} dates to ${req.windowStartIso}..${req.windowEndIso}${
        affectedIds.length > 1 ? ` (cascaded across ${affectedIds.length} launches)` : ''
      }.`,
      snapshotRevision: nextSnapshot.revision,
      deltas,
      snapshotAfter: nextSnapshot,
    });

    const clearanceSummary = evaluateCampaignClearance(nextSnapshot, { evaluatedAtIso: nowIso });
    const affectedSet = new Set(affectedIds);
    const outboxItems = this.createProjectionOutboxItems(nextSnapshot, nextSnapshot.stamp, affectedSet);

    const committed = await this.store.commitMutationAtomically({
      campaignId: req.campaignId,
      expectedStamp,
      nextSnapshot,
      events: [event],
      command: {
        commandId,
        requestHash,
        resultSummary: { revision: nextSnapshot.revision, affectedIds },
      },
      outboxItems,
      jqlProjection: buildJqlProjection(nextSnapshot, clearanceSummary),
    });

    if (req.syncJiraDueDate) {
      await Promise.all(
        affectedIds.map(async (id) => {
          const l = nextSnapshot.launches.find((x) => x.id === id);
          if (l?.jiraIssueKey) {
            await this.jira.updateIssueDueDate(l.jiraIssueKey, l.windowEndIso).catch((err) => {
              if (isNeedsAuthenticationError(err)) throw err;
            });
          }
        }),
      );
    }

    await this.projectAndRecordOutbox(
      nextSnapshot,
      clearanceSummary,
      outboxItems,
      `Launch Dates Updated (${targetLaunch.launchCode})`,
      undefined,
      affectedSet,
    );
    await this.jira.syncJqlIndexAsApp(this.store, nextSnapshot, clearanceSummary);

    const { payload } = await this.buildCampaignViewPayload(committed);
    return payload;
  }

  /** 12. seedPresetCampaign — Fast 4-frame genesis seed + 1-click auto-wired gate */
  async seedPresetCampaign(req: SeedPresetCampaignRequest): Promise<SeedPresetCampaignResponse> {
    const startMs = Date.now();
    if (!req.projectKey || !/^[A-Z][A-Z0-9_]{1,19}$/.test(req.projectKey.trim())) {
      throw new RightsServiceError(
        'VALIDATION_ERROR',
        'Valid Jira projectKey (e.g. MKT) is required to seed a campaign.',
      );
    }
    const projectKey = req.projectKey.trim();
    const currentUser = await this.jira.getCurrentUser();

    const bundle = createPresetCampaign(req.presetId, {
      projectKey,
      campaignId: req.presetId,
      actorAccountId: currentUser.accountId,
      actorDisplayName: currentUser.displayName,
      isExample: true,
    });

    // Create real [RightsWindow Example] Jira issues + optionally auto-wire rw-clearance-gate in parallel
    const [createdIssues, wiring] = await Promise.all([
      this.jira.createExampleIssues({
        projectKey,
        issueTypeId: req.issueTypeId,
        supportsDueDate: true,
        campaignName: bundle.snapshot.name,
        launches: bundle.snapshot.launches,
      }),
      req.autoWireWorkflowGate === false
        ? Promise.resolve({
            mode: 'MANUAL_REQUIRED' as const,
            message: 'Workflow gate auto-wiring skipped by request; real-time drift alarms remain active.',
            checkedAtIso: new Date().toISOString(),
          })
        : this.jira.autoWireWorkflowGate(projectKey, req.issueTypeId),
    ]);

    // Apply created Jira issue bindings across all 4 genesis frames & re-chain SHA-256 ledger
    const applyBindings = (snap: CampaignSnapshot, attachWiring: boolean): CampaignSnapshot => {
      const cloned = cloneCampaignSnapshot(snap);
      cloned.launches = cloned.launches.map((l) => {
        const rec = createdIssues[l.id];
        if (!rec) return l;
        return {
          ...l,
          jiraIssueId: rec.issueId,
          jiraIssueKey: rec.issueKey,
          jiraSummary: rec.summary,
        };
      });
      if (attachWiring) {
        cloned.workflowGateWiring = wiring;
      }
      const { stamp: _old, ...rest } = cloned;
      return {
        ...rest,
        stamp: computeSnapshotStamp(rest),
      };
    };

    const reChainedGenesis: AuditEventRecord[] = [];
    for (let i = 0; i < bundle.genesisEvents.length; i += 1) {
      const orig = bundle.genesisEvents[i];
      const isFinalFrame = i === bundle.genesisEvents.length - 1;
      const frameSnap = orig.snapshotAfter
        ? applyBindings(orig.snapshotAfter, isFinalFrame)
        : undefined;
      reChainedGenesis.push(
        appendAuditEvent(bundle.snapshot.campaignId, reChainedGenesis, {
          timestampIso: orig.timestampIso,
          actorAccountId: orig.actorAccountId,
          actorDisplayName: orig.actorDisplayName,
          actionType: orig.actionType,
          summary: orig.summary,
          snapshotRevision: orig.snapshotRevision,
          deltas: orig.deltas,
          ...(frameSnap ? { snapshotAfter: frameSnap } : {}),
        }),
      );
    }

    const finalSnapshot =
      reChainedGenesis[reChainedGenesis.length - 1]?.snapshotAfter ??
      applyBindings(bundle.snapshot, true);

    const clearanceSummary = evaluateCampaignClearance(finalSnapshot);
    const loaded = await this.store.seedCampaignAtomically({
      snapshot: finalSnapshot,
      genesisEvents: reChainedGenesis,
      createdByAccountId: currentUser.accountId,
      jqlProjection: buildJqlProjection(finalSnapshot, clearanceSummary),
    });

    // Project com.rightswindow.clearance properties + deterministic ADF receipt comments in parallel
    await Promise.all(
      finalSnapshot.launches.map(async (launch) => {
        const ev = clearanceSummary.launchEvaluations[launch.id];
        if (!launch.jiraIssueKey || !ev) return;
        await Promise.all([
          this.jira.projectClearanceProperty(
            launch.jiraIssueKey,
            finalSnapshot.campaignId,
            launch,
            ev,
          ),
          this.jira.postClearanceReceiptComment({
            campaignId: finalSnapshot.campaignId,
            launch,
            evaluation: ev,
            eventLabel: `Campaign Seeded (${finalSnapshot.name})`,
          }),
        ]);
      }),
    );

    await this.jira.syncJqlIndexAsApp(this.store, finalSnapshot, clearanceSummary);

    const { payload } = await this.buildCampaignViewPayload(loaded);
    const createdIssueKeys = Object.values(createdIssues)
      .map((i) => i.issueKey)
      .sort();

    return {
      campaign: payload,
      createdIssueKeys,
      workflowGateWired: wiring.mode === 'AUTO_WIRED',
      workflowGateMessage: wiring.message,
      durationMs: Date.now() - startMs,
    };
  }

  /** 13. resetDemoSite — Receipt-safe <4s Jira cleanup + 100% KVS GC */
  async resetDemoSite(req: ResetDemoSiteRequest): Promise<ResetDemoSiteResponse> {
    const startMs = Date.now();
    const currentUser = await this.jira.getCurrentUser();
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    await this.requireCoordinator(req.campaignId, currentUser);

    const jiraResult = await this.jira.deleteOrUnbindIssues(loaded.snapshot);
    await this.store.deleteCampaignData(req.campaignId);

    return {
      ...jiraResult,
      durationMs: Date.now() - startMs,
    };
  }

  /** 14. getAuditLedger */
  async getAuditLedger(req: { campaignId: Id }): Promise<AuditLedgerResponse> {
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    const [events, liveIssues] = await Promise.all([
      this.store.listAuditEvents(req.campaignId, { hydrateSnapshots: true }),
      this.jira.getIssuesLiveStatus(collectBoundIssueKeys(loaded.snapshot)),
    ]);

    const verification = runVerifyAuditChain(req.campaignId, events);
    const redactionCtx = buildRedactionContext(loaded.snapshot, liveIssues);
    // Strip heavy snapshotAfter from list response (Time-Travel Replay loads via getReplayFrame)
    const lightEvents = redactAuditEvents(events, redactionCtx).map(
      ({ snapshotAfter: _omit, ...rest }) => rest,
    );

    return {
      campaignId: req.campaignId,
      events: lightEvents,
      verification,
    };
  }

  /** 15. getReplayFrame — Deterministic Time-Travel Replay with LIVE 403 redaction! */
  async getReplayFrame(req: GetReplayFrameRequest): Promise<ReplayFramePayload> {
    if (!Number.isInteger(req.sequence) || req.sequence < 1) {
      throw new RightsServiceError('VALIDATION_ERROR', 'Replay sequence must be an integer >= 1.');
    }
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    const frameRecord = await this.store.getAuditEventWithSnapshot(req.campaignId, req.sequence);
    if (!frameRecord) {
      throw new RightsServiceError(
        'NOT_FOUND',
        `Replay frame #${req.sequence} not found in campaign "${req.campaignId}".`,
      );
    }

    // Collect EVERY bound Jira issue key across BOTH historical frame & current head for LIVE 403 checks
    const allKeys = Array.from(
      new Set([
        ...collectBoundIssueKeys(frameRecord.snapshot),
        ...collectBoundIssueKeys(loaded.snapshot),
      ]),
    );
    const [liveJiraIssues, stagedDrafts, activeDriftAlerts] = await Promise.all([
      this.jira.getIssuesLiveStatus(allKeys),
      this.store.listStagedDrafts(req.campaignId),
      this.store.listDriftAlerts(req.campaignId),
    ]);

    const clearanceSummary = evaluateCampaignClearance(frameRecord.snapshot, {
      evaluatedAtIso: frameRecord.event.timestampIso,
    });

    const rawFrame: ReplayFramePayload = {
      campaignId: req.campaignId,
      sequence: frameRecord.event.sequence,
      totalEvents: loaded.meta.eventCount,
      event: frameRecord.event,
      snapshot: frameRecord.snapshot,
      clearanceSummary,
      liveJiraIssues,
      stagedDrafts,
      headEventHash: loaded.head.eventHash,
      eventCount: loaded.meta.eventCount,
      activeDriftAlerts,
    };

    // Build combined live RedactionContext covering historical + head launches
    const mergedLaunches = new Map<Id, CampaignLaunch>();
    for (const l of loaded.snapshot.launches) mergedLaunches.set(l.id, l);
    for (const l of frameRecord.snapshot.launches) mergedLaunches.set(l.id, l);
    const combinedSnapshot: CampaignSnapshot = {
      ...frameRecord.snapshot,
      launches: Array.from(mergedLaunches.values()),
    };
    const redactionCtx = buildRedactionContext(combinedSnapshot, liveJiraIssues);

    return redactReplayFramePayload(rawFrame, redactionCtx);
  }

  /** 16. verifyAuditChain */
  async verifyAuditChain(req: { campaignId: Id }): Promise<LedgerVerificationResult> {
    await this.loadRequiredCampaign(req.campaignId);
    const events = await this.store.listAuditEvents(req.campaignId, { hydrateSnapshots: true });
    return runVerifyAuditChain(req.campaignId, events);
  }

  /** 17. stageRemediationDraft — Server-reverified & topologyHash/manifest-pinned */
  async stageRemediationDraft(
    req: StageRemediationDraftRequest,
  ): Promise<StagedRemediationDraft> {
    if (!req.rationale?.trim()) {
      throw new RightsServiceError('VALIDATION_ERROR', 'rationale is required.');
    }

    const currentUser = await this.jira.getCurrentUser();
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    const liveIssues = await this.jira.getIssuesLiveStatus(
      collectBoundIssueKeys(loaded.snapshot),
    );

    if (req.issueKey) {
      const status =
        liveIssues[req.issueKey] ?? (await this.jira.getSingleIssueLiveStatus(req.issueKey));
      if (!status.accessible) {
        throw new RightsServiceError('NOT_FOUND', OPAQUE_ISSUE_NOT_FOUND);
      }
    }

    const nowIso = new Date().toISOString();
    const beforeSummary = evaluateCampaignClearance(loaded.snapshot, { evaluatedAtIso: nowIso });
    const draftId = `dr_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;

    let verifiedSwaps: AssetSwapSpec[] = [];
    let verifiedCarveOuts: TerritoryCarveOutSlice[] = [];
    let releaseAssetIds: Id[] = [];
    let resolvedRequestedTargetLaunchIds: Id[] | undefined;
    if (req.targetLaunchIds && req.targetLaunchIds.length > 0) {
      const accessibleIds = await this.filterAccessibleLaunchIds(
        loaded.snapshot,
        req.targetLaunchIds,
        liveIssues,
      );
      resolvedRequestedTargetLaunchIds =
        accessibleIds.length > 0 ? accessibleIds : ['__rw_inaccessible_or_unknown__'];
    }
    let targetLaunchIds: Id[] =
      resolvedRequestedTargetLaunchIds &&
      resolvedRequestedTargetLaunchIds[0] !== '__rw_inaccessible_or_unknown__'
        ? [...resolvedRequestedTargetLaunchIds]
        : [];
    let totalSwapCostUsd = 0;
    let mediaProtectedUsd = 0;
    let executable = false;
    let verificationMode: StagedRemediationDraft['verificationMode'] = 'ADVISORY_ONLY';
    let status: StagedRemediationDraft['status'] = 'PENDING';

    if (req.remediationType === 'ASSET_SWAP') {
      const assetsById = new Map(loaded.snapshot.assets.map((a) => [a.id, a]));
      const candidateSwaps =
        req.swaps && req.swaps.length > 0
          ? req.swaps
          : runComputeMinCostSwap(loaded.snapshot, {
              targetLaunchIds: resolvedRequestedTargetLaunchIds,
            }).bestSwapPlan.swaps;

      let invalid = candidateSwaps.length === 0;
      for (const s of candidateSwaps) {
        const fromA = assetsById.get(s.fromAssetId);
        const toA = assetsById.get(s.toAssetId);
        if (!fromA || !toA || toA.releaseStatus !== 'SIGNED_VERIFIED' || s.fromAssetId === s.toAssetId) {
          invalid = true;
          break;
        }
      }

      if (invalid) {
        status = 'REJECTED';
        executable = false;
        verificationMode = 'REFUSED';
      } else {
        // Server re-verification: simulate swaps on a clone and measure exact clearance gain!
        const swappedSnap = applyAssetSwapsToSnapshot(
          loaded.snapshot,
          candidateSwaps.map((s) => ({
            fromAssetId: s.fromAssetId,
            toAssetId: s.toAssetId,
            deliverableIds: s.affectedDeliverableIds?.length ? s.affectedDeliverableIds : undefined,
          })),
        );
        const afterSummary = evaluateCampaignClearance(swappedSnap, { evaluatedAtIso: nowIso });
        const restoredIds = Object.keys(beforeSummary.launchEvaluations).filter(
          (id) =>
            !beforeSummary.launchEvaluations[id].isCleared &&
            afterSummary.launchEvaluations[id]?.isCleared,
        );
        const reducedRiskUsd = Math.max(
          0,
          beforeSummary.mediaAtRiskUsd - afterSummary.mediaAtRiskUsd,
        );

        // Allow staging pre-emptive swaps (e.g. AUD-12 -> AUD-19 for an upcoming +6d slip) when
        // target replacement preserves clearance & doesn't introduce new violations!
        const introducesNewBlock = Object.keys(beforeSummary.launchEvaluations).some(
          (id) =>
            beforeSummary.launchEvaluations[id].isCleared &&
            !afterSummary.launchEvaluations[id]?.isCleared,
        );

        if (introducesNewBlock) {
          status = 'REJECTED';
          executable = false;
          verificationMode = 'REFUSED';
        } else {
          verifiedSwaps = candidateSwaps.map((s) => {
            const fromA = assetsById.get(s.fromAssetId)!;
            const toA = assetsById.get(s.toAssetId)!;
            const delivIds =
              s.affectedDeliverableIds && s.affectedDeliverableIds.length > 0
                ? s.affectedDeliverableIds
                : loaded.snapshot.deliverables
                    .filter((d) => d.assetIds.includes(fromA.id))
                    .map((d) => d.id);
            return {
              fromAssetId: fromA.id,
              fromAssetCode: fromA.code,
              fromAssetName: fromA.name,
              toAssetId: toA.id,
              toAssetCode: toA.code,
              toAssetName: toA.name,
              swapCostUsd: toA.replacementCostUsd,
              affectedDeliverableIds: delivIds,
              restoredLaunchIds: restoredIds,
            };
          });
          totalSwapCostUsd = verifiedSwaps.reduce((acc, s) => acc + s.swapCostUsd, 0);
          mediaProtectedUsd =
            reducedRiskUsd > 0
              ? reducedRiskUsd
              : verifiedSwaps.reduce((acc, s) => {
                  const usage = beforeSummary.assetUsageIndex[s.fromAssetId];
                  return acc + (usage?.totalMediaUsd ?? 0);
                }, 0);
          if (targetLaunchIds.length === 0) {
            targetLaunchIds =
              restoredIds.length > 0
                ? restoredIds
                : Array.from(
                    new Set(
                      verifiedSwaps.flatMap(
                        (s) => beforeSummary.assetUsageIndex[s.fromAssetId]?.launchIds ?? [],
                      ),
                    ),
                  );
          }
          executable = true;
          verificationMode = 'SWAP_OPTIMAL_VERIFIED';
        }
      }
    } else if (req.remediationType === 'TERRITORY_CARVE_OUT') {
      const plan = runComputeMinCostSwap(loaded.snapshot, {
        targetLaunchIds: resolvedRequestedTargetLaunchIds,
        allowCarveOut: true,
      });
      verifiedCarveOuts =
        req.carveOuts && req.carveOuts.length > 0 ? req.carveOuts : plan.bestCarveOutPlan.slices;
      if (verifiedCarveOuts.length === 0) {
        status = 'REJECTED';
        executable = false;
        verificationMode = 'REFUSED';
      } else {
        executable = true;
        verificationMode = 'CARVE_OUT_VERIFIED';
        mediaProtectedUsd = plan.bestCarveOutPlan.preservedMediaUsd;
        if (targetLaunchIds.length === 0) {
          targetLaunchIds = Array.from(new Set(verifiedCarveOuts.map((c) => c.launchId)));
        }
      }
    } else if (req.remediationType === 'RELEASE_VERIFICATION') {
      releaseAssetIds =
        req.releaseAssetIds && req.releaseAssetIds.length > 0
          ? req.releaseAssetIds
          : loaded.snapshot.assets
              .filter((a) => a.releaseStatus !== 'SIGNED_VERIFIED')
              .map((a) => a.id);
      executable = false;
      verificationMode = 'RELEASE_CHECKLIST';
      mediaProtectedUsd = beforeSummary.mediaAtRiskUsd;
    } else {
      executable = false;
      verificationMode = 'ADVISORY_ONLY';
      mediaProtectedUsd = beforeSummary.mediaAtRiskUsd;
    }

    const draft: StagedRemediationDraft = {
      draftId,
      campaignId: req.campaignId,
      status,
      remediationType: req.remediationType,
      verificationMode,
      executable,
      rationale: req.rationale.trim(),
      ...(req.issueKey ? { issueKey: req.issueKey } : {}),
      targetLaunchIds,
      swaps: verifiedSwaps,
      carveOuts: verifiedCarveOuts,
      releaseAssetIds,
      totalSwapCostUsd,
      mediaProtectedUsd,
      pinnedSnapshotRevision: loaded.snapshot.revision,
      stagedByAccountId: currentUser.accountId,
      stagedByDisplayName: currentUser.displayName,
      stagedAtIso: nowIso,
    };

    if (status === 'PENDING') {
      const record: StoredDraftRecord = {
        draft,
        pinnedManifestHash: loaded.head.manifestHash,
        pinnedTopologyHash: computeTopologyHash(loaded.snapshot),
      };
      const event = this.buildNextAuditEventFromHead(loaded, {
        timestampIso: nowIso,
        actorAccountId: currentUser.accountId,
        actorDisplayName: currentUser.displayName,
        actionType: 'DRAFT_STAGED',
        summary: `Staged ${req.remediationType} draft ${draftId} (${verificationMode}) pinned to rev #${loaded.snapshot.revision}.`,
        snapshotRevision: loaded.snapshot.revision,
        deltas: [
          {
            entityKind: 'DRAFT',
            entityId: draftId,
            field: 'status',
            after: 'PENDING',
          },
        ],
      });

      // Commit head CAS + audit event + staged draft atomically (zero orphaned drafts on STALE_SNAPSHOT)
      await this.store.appendAuditEventAtomically({
        campaignId: req.campaignId,
        expectedStamp: loaded.head.stamp,
        event,
        stagedDraft: record,
      });
    }

    const redactionCtx = buildRedactionContext(loaded.snapshot, liveIssues);
    return redactStagedDrafts([draft], redactionCtx)[0];
  }

  /** 18. applyStagedDraft — Enforces Coordinator RBAC, topologyHash & manifest pinning, CAS */
  async applyStagedDraft(req: ApplyStagedDraftRequest): Promise<CampaignViewPayload> {
    const { commandId, expectedStamp } = this.requireCommandMetadata(
      req.commandId,
      req.expectedStamp,
    );
    const currentUser = await this.jira.getCurrentUser();
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    await this.requireCoordinator(req.campaignId, currentUser);

    const requestHash = computeRequestHash({
      op: 'applyStagedDraft',
      campaignId: req.campaignId,
      draftId: req.draftId,
      action: req.action,
    });
    const idemp = await this.store.checkIdempotentCommand(
      req.campaignId,
      commandId,
      requestHash,
    );
    if (idemp.hit) {
      return this.getCampaignState({ campaignId: req.campaignId });
    }

    const records = await this.store.listDraftRecords(req.campaignId);
    const record = records.find((r) => r.draft.draftId === req.draftId);
    if (!record) {
      throw new RightsServiceError('NOT_FOUND', `Staged draft "${req.draftId}" not found.`);
    }
    if (record.draft.status !== 'PENDING') {
      throw new RightsServiceError(
        'GUARD_BLOCKED',
        `Draft "${req.draftId}" is already ${record.draft.status}.`,
      );
    }

    const nowIso = new Date().toISOString();

    if (req.action === 'DISMISS') {
      const event = this.buildNextAuditEventFromHead(loaded, {
        timestampIso: nowIso,
        actorAccountId: currentUser.accountId,
        actorDisplayName: currentUser.displayName,
        actionType: 'DRAFT_DISMISSED',
        summary: `Dismissed staged remediation draft ${req.draftId}.`,
        snapshotRevision: loaded.snapshot.revision,
        deltas: [
          { entityKind: 'DRAFT', entityId: req.draftId, field: 'status', before: 'PENDING', after: 'DISMISSED' },
        ],
      });
      await this.store.appendAuditEventAtomically({
        campaignId: req.campaignId,
        expectedStamp,
        event,
        command: {
          commandId,
          requestHash,
          resultSummary: { revision: loaded.snapshot.revision, draftId: req.draftId, action: 'DISMISS' },
        },
      });
      await this.store.updateStagedDraft(req.campaignId, req.draftId, (r) => ({
        ...r,
        draft: {
          ...r.draft,
          status: 'DISMISSED',
          resolvedAtIso: nowIso,
          resolvedByDisplayName: currentUser.displayName,
        },
      }));
      return this.getCampaignState({ campaignId: req.campaignId });
    }

    // APPLY path: enforce executable + topologyHash & manifestHash pinning!
    if (!record.draft.executable) {
      throw new RightsServiceError(
        'GUARD_BLOCKED',
        `Draft "${req.draftId}" (${record.draft.verificationMode}) is advisory/checklist-only and cannot auto-execute.`,
      );
    }

    const liveTopologyHash = computeTopologyHash(loaded.snapshot);
    if (
      loaded.head.manifestHash !== record.pinnedManifestHash ||
      liveTopologyHash !== record.pinnedTopologyHash
    ) {
      throw new RightsServiceError(
        'STALE_SNAPSHOT',
        `Draft "${req.draftId}" was pinned to rev #${record.draft.pinnedSnapshotRevision} (topology changed). Recompute and stage a fresh draft.`,
      );
    }

    let mutatedClone: CampaignSnapshot;
    const deltas: AuditEventDelta[] = [
      { entityKind: 'DRAFT', entityId: req.draftId, field: 'status', before: 'PENDING', after: 'APPLIED' },
    ];

    if (record.draft.remediationType === 'ASSET_SWAP') {
      mutatedClone = applyAssetSwapsToSnapshot(
        loaded.snapshot,
        record.draft.swaps.map((s) => ({
          fromAssetId: s.fromAssetId,
          toAssetId: s.toAssetId,
          deliverableIds: s.affectedDeliverableIds.length > 0 ? s.affectedDeliverableIds : undefined,
        })),
      );
      for (const s of record.draft.swaps) {
        deltas.push({
          entityKind: 'ASSET',
          entityId: s.fromAssetId,
          field: 'replacedByAssetId',
          before: s.fromAssetId,
          after: s.toAssetId,
        });
      }
    } else if (record.draft.remediationType === 'TERRITORY_CARVE_OUT') {
      mutatedClone = cloneCampaignSnapshot(loaded.snapshot);
      const dropByLaunch = new Map<Id, Set<string>>();
      for (const slice of record.draft.carveOuts) {
        let set = dropByLaunch.get(slice.launchId);
        if (!set) {
          set = new Set();
          dropByLaunch.set(slice.launchId, set);
        }
        set.add(`${slice.territory}:${slice.channel}`);
      }
      for (const launch of mutatedClone.launches) {
        const drops = dropByLaunch.get(launch.id);
        if (!drops || drops.size === 0) continue;
        const remainingTerritories = new Set<CampaignLaunch['territories'][number]>();
        const remainingChannels = new Set<CampaignLaunch['channels'][number]>();
        for (const t of launch.territories) {
          for (const c of launch.channels) {
            if (!drops.has(`${t}:${c}`)) {
              remainingTerritories.add(t);
              remainingChannels.add(c);
            }
          }
        }
        launch.territories = Array.from(remainingTerritories);
        launch.channels = Array.from(remainingChannels);
        if (launch.sliceBudgets) {
          launch.sliceBudgets = launch.sliceBudgets.filter(
            (sb) => !drops.has(`${sb.territory}:${sb.channel}`),
          );
          launch.mediaBudgetUsd = launch.sliceBudgets.reduce((s, b) => s + b.mediaBudgetUsd, 0);
        } else {
          const loss = record.draft.carveOuts
            .filter((c) => c.launchId === launch.id)
            .reduce((s, c) => s + c.mediaLossUsd, 0);
          launch.mediaBudgetUsd = Math.max(0, launch.mediaBudgetUsd - loss);
        }
        deltas.push({
          entityKind: 'LAUNCH',
          entityId: launch.id,
          field: 'carvedOutSlices',
          after: Array.from(drops).join(', '),
        });
      }
    } else {
      throw new RightsServiceError('GUARD_BLOCKED', 'Unsupported executable remediation type.');
    }

    const nextDraftSnap: Omit<CampaignSnapshot, 'stamp'> = {
      ...mutatedClone,
      revision: loaded.snapshot.revision + 1,
      updatedAtIso: nowIso,
      updatedByAccountId: currentUser.accountId,
    };
    const nextSnapshot: CampaignSnapshot = {
      ...nextDraftSnap,
      stamp: computeSnapshotStamp(nextDraftSnap),
    };

    const event = this.buildNextAuditEventFromHead(loaded, {
      timestampIso: nowIso,
      actorAccountId: currentUser.accountId,
      actorDisplayName: currentUser.displayName,
      actionType: 'DRAFT_APPLIED',
      summary: `Applied staged ${record.draft.remediationType} draft ${req.draftId}: ${record.draft.rationale}`,
      snapshotRevision: nextSnapshot.revision,
      deltas,
      snapshotAfter: nextSnapshot,
    });

    const clearanceSummary = evaluateCampaignClearance(nextSnapshot, { evaluatedAtIso: nowIso });
    const outboxItems = this.createProjectionOutboxItems(nextSnapshot, nextSnapshot.stamp);

    const committed = await this.store.commitMutationAtomically({
      campaignId: req.campaignId,
      expectedStamp,
      nextSnapshot,
      events: [event],
      command: {
        commandId,
        requestHash,
        resultSummary: { revision: nextSnapshot.revision, draftId: req.draftId },
      },
      outboxItems,
      jqlProjection: buildJqlProjection(nextSnapshot, clearanceSummary),
    });

    await this.store.updateStagedDraft(req.campaignId, req.draftId, (r) => ({
      ...r,
      draft: {
        ...r.draft,
        status: 'APPLIED',
        resolvedAtIso: nowIso,
        resolvedByDisplayName: currentUser.displayName,
      },
    }));

    await this.projectAndRecordOutbox(
      nextSnapshot,
      clearanceSummary,
      outboxItems,
      `Remediation Draft Applied (${req.draftId})`,
      record.draft.rationale,
    );
    await this.jira.syncJqlIndexAsApp(this.store, nextSnapshot, clearanceSummary);

    const { payload } = await this.buildCampaignViewPayload(committed);
    return payload;
  }

  /** 19. testMcpTool — Invokes the exact live shared MCP/Rovo action handler */
  async testMcpTool(req: TestMcpToolRequest): Promise<McpToolTestResult> {
    if (!this.mcpExecutor) {
      throw new RightsServiceError('INTERNAL_ERROR', 'MCP action executor is not initialized.');
    }
    const startMs = Date.now();
    const output = await this.mcpExecutor(req.toolKey, req.inputs ?? {});
    return {
      toolKey: req.toolKey,
      durationMs: Date.now() - startMs,
      executedAtIso: new Date().toISOString(),
      output,
    };
  }

  /** 20. bindJiraIssue */
  async bindJiraIssue(req: BindJiraIssueRequest): Promise<CampaignViewPayload> {
    const { commandId, expectedStamp } = this.requireCommandMetadata(
      req.commandId,
      req.expectedStamp,
    );
    const currentUser = await this.jira.getCurrentUser();
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    await this.requireCoordinator(req.campaignId, currentUser);

    const requestHash = computeRequestHash({
      op: 'bindJiraIssue',
      campaignId: req.campaignId,
      issueKey: req.issueKey,
      launchId: req.launchId ?? '',
      createNewLaunch: req.createNewLaunch ?? null,
    });
    const idemp = await this.store.checkIdempotentCommand(
      req.campaignId,
      commandId,
      requestHash,
    );
    if (idemp.hit) {
      return this.getCampaignState({ campaignId: req.campaignId });
    }

    // Zero existence oracle: verify asUser() access to target Jira issue first
    const liveIssue = await this.jira.getSingleIssueLiveStatus(req.issueKey);
    if (!liveIssue.accessible) {
      throw new RightsServiceError('NOT_FOUND', OPAQUE_ISSUE_NOT_FOUND);
    }

    const cloned = cloneCampaignSnapshot(loaded.snapshot);
    let boundLaunchId: Id;

    if (req.launchId) {
      const existing = cloned.launches.find((l) => l.id === req.launchId);
      if (!existing) {
        throw new RightsServiceError('NOT_FOUND', OPAQUE_LAUNCH_NOT_FOUND);
      }
      existing.jiraIssueId = liveIssue.issueId;
      existing.jiraIssueKey = liveIssue.issueKey;
      existing.jiraSummary = liveIssue.summary;
      boundLaunchId = existing.id;
    } else if (req.createNewLaunch) {
      const c = req.createNewLaunch;
      if (!isValidIsoDate(c.windowStartIso) || !isValidIsoDate(c.windowEndIso)) {
        throw new RightsServiceError('VALIDATION_ERROR', 'Invalid launch date window.');
      }
      if (compareIsoDates(c.windowStartIso, c.windowEndIso) > 0) {
        throw new RightsServiceError(
          'VALIDATION_ERROR',
          `Launch windowStartIso (${c.windowStartIso}) cannot be after windowEndIso (${c.windowEndIso}).`,
        );
      }
      if (
        typeof c.mediaBudgetUsd !== 'number' ||
        !Number.isFinite(c.mediaBudgetUsd) ||
        c.mediaBudgetUsd < 0
      ) {
        throw new RightsServiceError(
          'VALIDATION_ERROR',
          'mediaBudgetUsd must be a finite non-negative number.',
        );
      }
      if (
        !Array.isArray(c.territories) ||
        c.territories.length === 0 ||
        c.territories.some((t) => !isTerritory(t))
      ) {
        throw new RightsServiceError(
          'VALIDATION_ERROR',
          'createNewLaunch requires at least one valid territory.',
        );
      }
      if (
        !Array.isArray(c.channels) ||
        c.channels.length === 0 ||
        c.channels.some((ch) => !isChannel(ch))
      ) {
        throw new RightsServiceError(
          'VALIDATION_ERROR',
          'createNewLaunch requires at least one valid channel.',
        );
      }

      const rawLaunchCode =
        typeof c.launchCode === 'string' && c.launchCode.length > 0
          ? c.launchCode
          : liveIssue.issueKey;
      if (
        FORBIDDEN_PROTO_KEYS.has(rawLaunchCode.trim()) ||
        rawLaunchCode.includes('\x00') ||
        rawLaunchCode.length > 120
      ) {
        throw new RightsServiceError(
          'VALIDATION_ERROR',
          `Invalid launchCode "${rawLaunchCode}".`,
        );
      }
      boundLaunchId = rawLaunchCode;
      if (cloned.launches.some((l) => l.id === boundLaunchId)) {
        throw new RightsServiceError(
          'VALIDATION_ERROR',
          `Launch "${boundLaunchId}" already exists in campaign "${req.campaignId}".`,
        );
      }

      const deps = c.dependsOnLaunchIds ?? [];
      if (!Array.isArray(deps)) {
        throw new RightsServiceError('VALIDATION_ERROR', 'dependsOnLaunchIds must be an array.');
      }
      const existingLaunchIds = new Set(cloned.launches.map((l) => l.id));
      for (const depId of deps) {
        if (
          typeof depId !== 'string' ||
          FORBIDDEN_PROTO_KEYS.has(depId.trim()) ||
          depId === boundLaunchId ||
          depId === liveIssue.issueKey ||
          !existingLaunchIds.has(depId)
        ) {
          throw new RightsServiceError(
            'VALIDATION_ERROR',
            `Invalid, unknown, or self-cyclic launch dependency "${String(depId)}".`,
          );
        }
      }

      cloned.launches.push({
        id: boundLaunchId,
        launchCode: rawLaunchCode,
        name: c.name,
        regionLabel: c.regionLabel,
        jiraIssueId: liveIssue.issueId,
        jiraIssueKey: liveIssue.issueKey,
        jiraSummary: liveIssue.summary,
        territories: c.territories,
        channels: c.channels,
        windowStartIso: c.windowStartIso,
        windowEndIso: c.windowEndIso,
        mediaBudgetUsd: c.mediaBudgetUsd,
        deliverableIds: c.deliverableIds,
        dependsOnLaunchIds: deps,
        competitorCategories: c.competitorCategories ?? [],
        ownerDisplayName: currentUser.displayName,
        statusHint: 'PLANNED',
      });
    } else {
      throw new RightsServiceError(
        'VALIDATION_ERROR',
        'Either launchId or createNewLaunch must be provided.',
      );
    }

    const nowIso = new Date().toISOString();
    const nextDraft: Omit<CampaignSnapshot, 'stamp'> = {
      ...cloned,
      revision: loaded.snapshot.revision + 1,
      updatedAtIso: nowIso,
      updatedByAccountId: currentUser.accountId,
    };
    const nextSnapshot: CampaignSnapshot = {
      ...nextDraft,
      stamp: computeSnapshotStamp(nextDraft),
    };

    const event = this.buildNextAuditEventFromHead(loaded, {
      timestampIso: nowIso,
      actorAccountId: currentUser.accountId,
      actorDisplayName: currentUser.displayName,
      actionType: 'LAUNCH_BOUND',
      summary: `Bound Jira issue ${liveIssue.issueKey} to launch ${boundLaunchId}.`,
      snapshotRevision: nextSnapshot.revision,
      deltas: [
        { entityKind: 'LAUNCH', entityId: boundLaunchId, field: 'jiraIssueKey', after: liveIssue.issueKey },
      ],
      snapshotAfter: nextSnapshot,
    });

    const clearanceSummary = evaluateCampaignClearance(nextSnapshot, { evaluatedAtIso: nowIso });
    const targetSet = new Set([boundLaunchId]);
    const outboxItems = this.createProjectionOutboxItems(nextSnapshot, nextSnapshot.stamp, targetSet);

    const committed = await this.store.commitMutationAtomically({
      campaignId: req.campaignId,
      expectedStamp,
      nextSnapshot,
      events: [event],
      command: {
        commandId,
        requestHash,
        resultSummary: { revision: nextSnapshot.revision, boundLaunchId, issueKey: liveIssue.issueKey },
      },
      outboxItems,
      jqlProjection: buildJqlProjection(nextSnapshot, clearanceSummary),
    });

    await this.projectAndRecordOutbox(
      nextSnapshot,
      clearanceSummary,
      outboxItems,
      `Jira Issue Bound (${liveIssue.issueKey})`,
      undefined,
      targetSet,
    );
    await this.jira.syncJqlIndexAsApp(this.store, nextSnapshot, clearanceSummary);

    const { payload } = await this.buildCampaignViewPayload(committed);
    return payload;
  }

  /** 21. unbindJiraIssue */
  async unbindJiraIssue(req: UnbindJiraIssueRequest): Promise<CampaignViewPayload> {
    const { commandId, expectedStamp } = this.requireCommandMetadata(
      req.commandId,
      req.expectedStamp,
    );
    const currentUser = await this.jira.getCurrentUser();
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    await this.requireCoordinator(req.campaignId, currentUser);

    const requestHash = computeRequestHash({
      op: 'unbindJiraIssue',
      campaignId: req.campaignId,
      launchId: req.launchId,
    });
    const idemp = await this.store.checkIdempotentCommand(
      req.campaignId,
      commandId,
      requestHash,
    );
    if (idemp.hit) {
      return this.getCampaignState({ campaignId: req.campaignId });
    }

    const cloned = cloneCampaignSnapshot(loaded.snapshot);
    const target = cloned.launches.find((l) => l.id === req.launchId);
    if (!target) {
      throw new RightsServiceError('NOT_FOUND', OPAQUE_LAUNCH_NOT_FOUND);
    }

    const prevKey = target.jiraIssueKey;
    target.jiraIssueId = undefined;
    target.jiraIssueKey = undefined;
    target.jiraSummary = undefined;

    const nowIso = new Date().toISOString();
    const nextDraft: Omit<CampaignSnapshot, 'stamp'> = {
      ...cloned,
      revision: loaded.snapshot.revision + 1,
      updatedAtIso: nowIso,
      updatedByAccountId: currentUser.accountId,
    };
    const nextSnapshot: CampaignSnapshot = {
      ...nextDraft,
      stamp: computeSnapshotStamp(nextDraft),
    };

    const event = this.buildNextAuditEventFromHead(loaded, {
      timestampIso: nowIso,
      actorAccountId: currentUser.accountId,
      actorDisplayName: currentUser.displayName,
      actionType: 'LAUNCH_UNBOUND',
      summary: `Unbound Jira issue ${prevKey ?? '(none)'} from launch ${target.id}.`,
      snapshotRevision: nextSnapshot.revision,
      deltas: [
        { entityKind: 'LAUNCH', entityId: target.id, field: 'jiraIssueKey', before: prevKey, after: '' },
      ],
      snapshotAfter: nextSnapshot,
    });

    const clearanceSummary = evaluateCampaignClearance(nextSnapshot, { evaluatedAtIso: nowIso });
    const committed = await this.store.commitMutationAtomically({
      campaignId: req.campaignId,
      expectedStamp,
      nextSnapshot,
      events: [event],
      command: {
        commandId,
        requestHash,
        resultSummary: { revision: nextSnapshot.revision, launchId: target.id },
      },
      jqlProjection: buildJqlProjection(nextSnapshot, clearanceSummary),
    });

    if (prevKey) {
      await this.jira.deleteClearanceProperty(prevKey).catch((err) => {
        if (isNeedsAuthenticationError(err)) throw err;
      });
    }
    await this.jira.syncJqlIndexAsApp(this.store, nextSnapshot, clearanceSummary);

    const { payload } = await this.buildCampaignViewPayload(committed);
    return payload;
  }

  /** 22. searchJiraIssues */
  async searchJiraIssues(req: {
    query: string;
    projectKey?: string;
  }): Promise<JiraSearchCandidate[]> {
    return this.jira.searchIssues(req.query ?? '', req.projectKey);
  }

  /** 23. getCampaignHeadStatus */
  async getCampaignHeadStatus(req: { campaignId: Id }): Promise<CampaignHeadStatusResponse> {
    const head = await this.store.getHead(req.campaignId);
    if (!head) {
      throw new RightsServiceError('NOT_FOUND', `Campaign "${req.campaignId}" not found.`);
    }
    return {
      campaignId: req.campaignId,
      stamp: head.stamp,
      revision: head.revision,
      headEventHash: head.eventHash,
    };
  }

  /** 24. primeUserConsent */
  async primeUserConsent(): Promise<PrimeUserConsentResponse> {
    return this.jira.primeUserConsent();
  }

  /** 25. exportClearancePacket — Live-redacted JSON or CSV clearance certificate packet */
  async exportClearancePacket(
    req: ExportClearancePacketRequest,
  ): Promise<ExportClearancePacketResponse> {
    const loaded = await this.loadRequiredCampaign(req.campaignId);
    const [{ payload }, verification] = await Promise.all([
      this.buildCampaignViewPayload(loaded),
      this.verifyAuditChain({ campaignId: req.campaignId }),
    ]);

    const evaluations = req.launchId
      ? Object.values(payload.clearanceSummary.launchEvaluations).filter(
          (e) => e.launchId === req.launchId || e.launchCode === req.launchId,
        )
      : Object.values(payload.clearanceSummary.launchEvaluations);

    if (req.format === 'csv') {
      const headers = [
        'campaignId',
        'launchId',
        'launchCode',
        'jiraIssueKey',
        'clearanceState',
        'isCleared',
        'mediaBudgetUsd',
        'mediaAtRiskUsd',
        'earliestExpiryIso',
        'blockedAssetIds',
        'certificateHash',
      ];
      const rows = evaluations.map((e) =>
        [
          payload.snapshot.campaignId,
          e.launchId,
          e.launchCode,
          e.jiraIssueKey ?? '',
          e.clearanceState,
          e.isCleared,
          e.mediaBudgetUsd,
          e.mediaAtRiskUsd,
          e.earliestExpiryIso ?? '',
          e.blockedAssetIds.join(';'),
          e.certificate.digestSha256,
        ]
          .map(escapeCsvCell)
          .join(','),
      );
      return {
        filename: `rightswindow-${payload.snapshot.campaignId}-rev${payload.snapshot.revision}.csv`,
        mimeType: 'text/csv;charset=utf-8',
        content: [headers.join(','), ...rows].join('\n'),
      };
    }

    const packet = {
      schema: 'rightswindow-clearance-packet-v1',
      exportedAtIso: new Date().toISOString(),
      campaign: {
        campaignId: payload.snapshot.campaignId,
        name: payload.snapshot.name,
        projectKey: payload.snapshot.projectKey,
        revision: payload.snapshot.revision,
        referenceDateIso: payload.snapshot.referenceDateIso,
      },
      ledgerVerification: verification,
      summary: {
        totalLaunchCount: payload.clearanceSummary.totalLaunchCount,
        clearedLaunchCount: payload.clearanceSummary.clearedLaunchCount,
        blockedLaunchCount: payload.clearanceSummary.blockedLaunchCount,
        totalMediaBudgetUsd: payload.clearanceSummary.totalMediaBudgetUsd,
        mediaAtRiskUsd: payload.clearanceSummary.mediaAtRiskUsd,
      },
      launches: evaluations,
    };

    return {
      filename: `rightswindow-${payload.snapshot.campaignId}-rev${payload.snapshot.revision}.json`,
      mimeType: 'application/json;charset=utf-8',
      content: JSON.stringify(packet, null, 2),
    };
  }
}


