/**
 * RightsWindow — Frozen Custom UI <-> Forge Resolver RPC Contract (Wave 0)
 *
 * Covers all 7 Jira UI surfaces, Automation config, and Live MCP Tool Tester.
 * Zero runtime Forge imports so both backend and React 19 UI import directly.
 */

import type {
  AssetSwapSpec,
  AuditEventRecord,
  CampaignClearanceSummary,
  CampaignSnapshot,
  Channel,
  CompetitorCategory,
  DriftAlertSummary,
  ExclusivityRestriction,
  Id,
  IsoDate,
  LaunchClearanceEvaluation,
  LedgerVerificationResult,
  MinCostSwapPlan,
  PresetId,
  RemediationType,
  ReplayFrame,
  RevocationSimulationResult,
  RightsRiderAmendment,
  RightsRiderAuditResult,
  SlipSimulationResult,
  StagedRemediationDraft,
  Territory,
  TerritoryCarveOutSlice,
} from '../domain/rightswindow/types';

export type { PresetId };

export interface CurrentUserInfo {
  accountId: string;
  displayName: string;
  avatarUrl?: string;
}

export interface CompatibleProjectInfo {
  id: string;
  key: string;
  name: string;
  style: string;
  projectTypeKey: string;
  issueTypeId: string;
  issueTypeName: string;
  supportsDueDate: boolean;
}

export interface CompatibleProjectsResponse {
  projects: CompatibleProjectInfo[];
  filteredNotes: string[];
  fetchedAtIso: string;
}

export interface CampaignSummary {
  campaignId: Id;
  name: string;
  presetId?: PresetId;
  projectKey: string;
  isExample: boolean;
  revision: number;
  launchCount: number;
  clearedLaunchCount: number;
  blockedLaunchCount: number;
  expiringSoonCount: number;
  totalMediaBudgetUsd: number;
  mediaAtRiskUsd: number;
  hasExclusivityClash: boolean;
  headEventHash: string;
}

export interface JiraIssueLiveStatus {
  issueId: string;
  issueKey: string;
  summary: string;
  statusName: string;
  statusCategoryKey: string;
  dueDate?: string | null;
  accessible: boolean;
  errorCode?: 'NOT_FOUND' | 'FORBIDDEN';
}

export interface CampaignViewPayload {
  snapshot: CampaignSnapshot;
  clearanceSummary: CampaignClearanceSummary;
  liveJiraIssues: Record<string, JiraIssueLiveStatus>;
  stagedDrafts: StagedRemediationDraft[];
  headEventHash: string;
  eventCount: number;
  activeDriftAlerts: DriftAlertSummary[];
  failedOutboxCount: number;
  evaluatedAtIso: string;
}

export interface BootstrapResponse {
  currentUser: CurrentUserInfo;
  appAri: string;
  mcpEndpointUrl: string;
  campaigns: CampaignSummary[];
  activeCampaign?: CampaignViewPayload;
  boundLaunchForIssue?: {
    campaignId: Id;
    launchId: Id;
    evaluation: LaunchClearanceEvaluation;
  };
}

export interface JiraSearchCandidate {
  issueId: string;
  issueKey: string;
  summary: string;
  projectKey: string;
  statusName: string;
  dueDate?: string | null;
}

// ---------------------------------------------------------------------------
// Request & Response Payloads
// ---------------------------------------------------------------------------

export interface GetBootstrapRequest {
  projectKey?: string;
  issueKey?: string;
  campaignId?: Id;
}

export interface ListCompatibleProjectsRequest {
  forceRefresh?: boolean;
}

export interface GetCampaignStateRequest {
  campaignId: Id;
  includeOutbox?: boolean;
}

export interface EvaluateLaunchRequest {
  campaignId: Id;
  launchId: Id;
}

export interface SimulateDateSlipRequest {
  campaignId: Id;
  launchId: Id;
  slipDays: number;
  cascadeDependents?: boolean;
  includeSwapPreview?: boolean;
}

export interface SimulateRevocationRequest {
  campaignId: Id;
  assetId: Id;
  revokedTerritories?: Territory[];
  revokedChannels?: Channel[];
  effectiveFromIso?: IsoDate;
  revokeEntireAsset?: boolean;
  addedExclusivity?: ExclusivityRestriction;
  includeSwapPreview?: boolean;
}

export interface ComputeMinCostSwapRequest {
  campaignId: Id;
  targetLaunchIds?: Id[];
  /** Optional counterfactual slip overlay to optimize against before committing date changes. */
  slipOverlay?: {
    launchId: Id;
    slipDays: number;
    cascadeDependents?: boolean;
  };
  allowCarveOut?: boolean;
  maxBudgetUsd?: number;
}

export interface ApplyAssetSwapRequest {
  campaignId: Id;
  swaps: Array<{
    fromAssetId: Id;
    toAssetId: Id;
    deliverableIds?: Id[];
  }>;
  rationale?: string;
  expectedStamp: string;
  commandId: Id;
}

export interface AuditRightsRiderRequest {
  campaignId: Id;
  riderSourceText: string;
  amendments: RightsRiderAmendment[];
  launchKeyOrId?: string;
  computeRemediation?: boolean;
}

export interface RecordReleaseVerificationRequest {
  campaignId: Id;
  assetId: Id;
  releaseReference: string;
  signerName: string;
  signedAtIso: string;
  notes?: string;
  expectedStamp: string;
  commandId: Id;
}

export interface UpdateLaunchDatesRequest {
  campaignId: Id;
  launchId: Id;
  windowStartIso: IsoDate;
  windowEndIso: IsoDate;
  cascadeDependents?: boolean;
  syncJiraDueDate?: boolean;
  expectedStamp: string;
  commandId: Id;
}

export interface SeedPresetCampaignRequest {
  presetId: PresetId;
  projectKey: string;
  issueTypeId?: string;
  autoWireWorkflowGate?: boolean;
}

export interface SeedPresetCampaignResponse {
  campaign: CampaignViewPayload;
  createdIssueKeys: string[];
  workflowGateWired: boolean;
  workflowGateMessage: string;
  durationMs: number;
}

export interface ResetDemoSiteRequest {
  campaignId: Id;
}

export interface ResetDemoSiteResponse {
  deletedIssueKeys: string[];
  unboundIssueKeys: string[];
  skippedIssueKeys: string[];
  durationMs: number;
}

export interface AuditLedgerResponse {
  campaignId: Id;
  events: AuditEventRecord[];
  verification: LedgerVerificationResult;
}

export interface GetReplayFrameRequest {
  campaignId: Id;
  sequence: number;
}

export interface ReplayFramePayload extends ReplayFrame {
  liveJiraIssues: Record<string, JiraIssueLiveStatus>;
  stagedDrafts: StagedRemediationDraft[];
  headEventHash: string;
  eventCount: number;
  activeDriftAlerts: DriftAlertSummary[];
}

export interface StageRemediationDraftRequest {
  campaignId: Id;
  remediationType: RemediationType;
  rationale: string;
  swaps?: AssetSwapSpec[];
  carveOuts?: TerritoryCarveOutSlice[];
  releaseAssetIds?: Id[];
  targetLaunchIds?: Id[];
  issueKey?: string;
  expectedStamp?: string;
  commandId?: Id;
}

export interface ApplyStagedDraftRequest {
  campaignId: Id;
  draftId: Id;
  action: 'APPLY' | 'DISMISS';
  expectedStamp: string;
  commandId: Id;
}

export const MCP_TOOL_KEYS = [
  'list-campaigns',
  'evaluate-launch-clearance',
  'simulate-date-slip',
  'compute-min-cost-swap',
  'audit-rights-rider',
  'inspect-asset-blast-radius',
  'inspect-audit-forensics',
  'stage-clearance-remediation',
] as const;

export type McpToolKey = (typeof MCP_TOOL_KEYS)[number];

export interface TestMcpToolRequest {
  toolKey: McpToolKey;
  inputs: Record<string, unknown>;
}

export interface McpToolTestResult {
  toolKey: McpToolKey;
  durationMs: number;
  executedAtIso: string;
  output: Record<string, unknown>;
}

export interface CreateLaunchInput {
  launchCode: string;
  name: string;
  regionLabel: string;
  territories: Territory[];
  channels: Channel[];
  windowStartIso: IsoDate;
  windowEndIso: IsoDate;
  mediaBudgetUsd: number;
  deliverableIds: Id[];
  dependsOnLaunchIds?: Id[];
  competitorCategories?: CompetitorCategory[];
}

export interface BindJiraIssueRequest {
  campaignId: Id;
  issueKey: string;
  /** Bind to an existing launch ID, or provide createNewLaunch to create + bind. */
  launchId?: Id;
  createNewLaunch?: CreateLaunchInput;
  expectedStamp: string;
  commandId: Id;
}

export interface UnbindJiraIssueRequest {
  campaignId: Id;
  launchId: Id;
  expectedStamp: string;
  commandId: Id;
}

export interface CampaignHeadStatusResponse {
  campaignId: Id;
  stamp: string;
  revision: number;
  headEventHash: string;
}

export interface PrimeUserConsentResponse {
  consented: boolean;
  currentUser: CurrentUserInfo;
  checkedAtIso: string;
}

export interface ExportClearancePacketRequest {
  campaignId: Id;
  launchId?: Id;
  format: 'json' | 'csv';
}

export interface ExportClearancePacketResponse {
  filename: string;
  mimeType: string;
  content: string;
}

// ---------------------------------------------------------------------------
// Uniform Error Envelope & Frozen Method Registry
// ---------------------------------------------------------------------------

export interface ResolverErrorPayload {
  ok: false;
  code:
    | 'NEEDS_AUTHENTICATION'
    | 'STALE_SNAPSHOT'
    | 'VALIDATION_ERROR'
    | 'GUARD_BLOCKED'
    | 'NOT_FOUND'
    | 'FORBIDDEN'
    | 'RATE_LIMITED'
    | 'INTERNAL_ERROR';
  message: string;
  retryAfterSeconds?: number;
  details?: Record<string, unknown>;
}

export type ResolverResponse<T> = { ok: true; data: T } | ResolverErrorPayload;

export const RESOLVER_METHODS = {
  getBootstrap: 'getBootstrap',
  listCompatibleProjects: 'listCompatibleProjects',
  getCampaignState: 'getCampaignState',
  evaluateLaunch: 'evaluateLaunch',
  simulateDateSlip: 'simulateDateSlip',
  simulateRevocation: 'simulateRevocation',
  computeMinCostSwap: 'computeMinCostSwap',
  applyAssetSwap: 'applyAssetSwap',
  auditRightsRider: 'auditRightsRider',
  recordReleaseVerification: 'recordReleaseVerification',
  updateLaunchDates: 'updateLaunchDates',
  seedPresetCampaign: 'seedPresetCampaign',
  resetDemoSite: 'resetDemoSite',
  getAuditLedger: 'getAuditLedger',
  getReplayFrame: 'getReplayFrame',
  verifyAuditChain: 'verifyAuditChain',
  stageRemediationDraft: 'stageRemediationDraft',
  applyStagedDraft: 'applyStagedDraft',
  testMcpTool: 'testMcpTool',
  bindJiraIssue: 'bindJiraIssue',
  unbindJiraIssue: 'unbindJiraIssue',
  searchJiraIssues: 'searchJiraIssues',
  getCampaignHeadStatus: 'getCampaignHeadStatus',
  primeUserConsent: 'primeUserConsent',
  exportClearancePacket: 'exportClearancePacket',
} as const;

export type ResolverMethodName = keyof ResolverMethodMap;

export interface ResolverMethodMap {
  getBootstrap: { req: GetBootstrapRequest; res: BootstrapResponse };
  listCompatibleProjects: { req: ListCompatibleProjectsRequest; res: CompatibleProjectsResponse };
  getCampaignState: { req: GetCampaignStateRequest; res: CampaignViewPayload };
  evaluateLaunch: { req: EvaluateLaunchRequest; res: LaunchClearanceEvaluation };
  simulateDateSlip: { req: SimulateDateSlipRequest; res: SlipSimulationResult };
  simulateRevocation: { req: SimulateRevocationRequest; res: RevocationSimulationResult };
  computeMinCostSwap: { req: ComputeMinCostSwapRequest; res: MinCostSwapPlan };
  applyAssetSwap: { req: ApplyAssetSwapRequest; res: CampaignViewPayload };
  auditRightsRider: { req: AuditRightsRiderRequest; res: RightsRiderAuditResult };
  recordReleaseVerification: { req: RecordReleaseVerificationRequest; res: CampaignViewPayload };
  updateLaunchDates: { req: UpdateLaunchDatesRequest; res: CampaignViewPayload };
  seedPresetCampaign: { req: SeedPresetCampaignRequest; res: SeedPresetCampaignResponse };
  resetDemoSite: { req: ResetDemoSiteRequest; res: ResetDemoSiteResponse };
  getAuditLedger: { req: { campaignId: Id }; res: AuditLedgerResponse };
  getReplayFrame: { req: GetReplayFrameRequest; res: ReplayFramePayload };
  verifyAuditChain: { req: { campaignId: Id }; res: LedgerVerificationResult };
  stageRemediationDraft: { req: StageRemediationDraftRequest; res: StagedRemediationDraft };
  applyStagedDraft: { req: ApplyStagedDraftRequest; res: CampaignViewPayload };
  testMcpTool: { req: TestMcpToolRequest; res: McpToolTestResult };
  bindJiraIssue: { req: BindJiraIssueRequest; res: CampaignViewPayload };
  unbindJiraIssue: { req: UnbindJiraIssueRequest; res: CampaignViewPayload };
  searchJiraIssues: { req: { query: string; projectKey?: string }; res: JiraSearchCandidate[] };
  getCampaignHeadStatus: { req: { campaignId: Id }; res: CampaignHeadStatusResponse };
  primeUserConsent: { req: Record<string, never>; res: PrimeUserConsentResponse };
  exportClearancePacket: { req: ExportClearancePacketRequest; res: ExportClearancePacketResponse };
}
