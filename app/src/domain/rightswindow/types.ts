/**
 * RightsWindow — Frozen Pure-TypeScript Domain Contracts (Wave 0)
 *
 * ZERO Forge, Node-only, or browser-only imports.
 * Shared identically by domain solvers, Forge backend, and React 19 Custom UI.
 */

export type Id = string;

/** ISO calendar date string in YYYY-MM-DD format (UTC). */
export type IsoDate = string;

/** Full ISO-8601 UTC timestamp (e.g. 2026-01-05T10:00:00.000Z). */
export type IsoTimestamp = string;

export const TERRITORIES = ['US', 'UK', 'EU', 'DACH', 'APAC', 'GLOBAL'] as const;
export type Territory = (typeof TERRITORIES)[number];

export const CHANNELS = ['WEB', 'PAID_SOCIAL', 'BROADCAST', 'PRINT', 'OOH'] as const;
export type Channel = (typeof CHANNELS)[number];

export const COMPETITOR_CATEGORIES = [
  'AUTOMOTIVE',
  'FINTECH',
  'CONSUMER_ELECTRONICS',
  'AI_CLOUD',
  'LUXURY_RETAIL',
  'BEVERAGE',
  'TELECOM',
  'HEALTHCARE',
] as const;
export type CompetitorCategory = (typeof COMPETITOR_CATEGORIES)[number];

export const ASSET_KINDS = [
  'AUDIO_TRACK',
  'VOICEOVER_TALENT',
  'LIKENESS_TALENT',
  'CUSTOMER_LOGO',
  'STOCK_FOOTAGE',
  'LEGAL_CLAIM',
  'PHOTOGRAPHY',
] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export type ReleaseStatus =
  | 'SIGNED_VERIFIED'
  | 'UNSIGNED'
  | 'PENDING_LEGAL'
  | 'EXPIRED_RELEASE'
  | 'REVOKED';

export type ClearanceState =
  | 'CLEARED'
  | 'EXPIRING_SOON'
  | 'BLOCKED_EXPIRED'
  | 'BLOCKED_TERRITORY'
  | 'BLOCKED_CHANNEL'
  | 'BLOCKED_EXCLUSIVITY'
  | 'UNKNOWN_MISSING_RELEASE'
  | 'LICENSE_REVOKED';

export type DeliverableKind =
  | 'HERO_VIDEO'
  | 'SOCIAL_CUTDOWN'
  | 'LAUNCH_DECK'
  | 'PRINT_KEY_VISUAL'
  | 'BROADCAST_SPOT'
  | 'LANDING_PAGE';

export type PresetId = 'q1-global-launch' | 'summer-brand-rebrand' | 'holiday-broadcast';

// ---------------------------------------------------------------------------
// 4D Rights Model (CampaignLaunch -> CompositeDeliverable -> AtomicRightsAsset)
// ---------------------------------------------------------------------------

export interface RightsGrant {
  id: Id;
  grantLabel?: string;
  territories: Territory[];
  /** Explicit territory carve-outs overriding inherited coverage (e.g. EU minus DACH). */
  excludedTerritories?: Territory[];
  channels: Channel[];
  excludedChannels?: Channel[];
  validFromIso: IsoDate;
  validUntilIso: IsoDate;
}

export interface ExclusivityRestriction {
  id: Id;
  category: CompetitorCategory;
  competitorName: string;
  territories: Territory[];
  channels: Channel[];
  validFromIso: IsoDate;
  validUntilIso: IsoDate;
  clauseReference: string;
}

export interface ReleaseAttestation {
  releaseReference: string;
  signerName: string;
  signedAtIso: IsoTimestamp;
  recordedByAccountId: string;
  recordedByDisplayName: string;
  notes?: string;
}

export interface AtomicRightsAsset {
  id: Id;
  code: string;
  name: string;
  kind: AssetKind;
  /** Compatibility slot tag for asset substitution (e.g. 'HERO_AUDIO_BED', 'CUSTOMER_LOGO'). */
  roleTag: string;
  licensor: string;
  releaseStatus: ReleaseStatus;
  releaseAttestation?: ReleaseAttestation;
  grants: RightsGrant[];
  exclusivityRestrictions: ExclusivityRestriction[];
  /** Incremental licensing/production cost in USD to adopt this asset as a swap replacement. */
  replacementCostUsd: number;
  /** Optional explicit asset IDs this pre-cleared backup can substitute for. */
  replacesAssetIds?: Id[];
  /** True when asset lives in the pre-cleared backup pool until swapped into a deliverable. */
  isBackupPoolAsset?: boolean;
  notes?: string;
}

export interface CompositeDeliverable {
  id: Id;
  code: string;
  name: string;
  kind: DeliverableKind;
  assetIds: Id[];
  /** Optional nested composite deliverables (evaluated cycle-safely as a DAG). */
  childDeliverableIds?: Id[];
  durationSeconds?: number;
  notes?: string;
}

export interface BudgetSlice {
  territory: Territory;
  channel: Channel;
  mediaBudgetUsd: number;
}

export type LaunchLifecycleHint = 'PLANNED' | 'IN_REVIEW' | 'LIVE' | 'PAUSED';

export interface CampaignLaunch {
  id: Id;
  launchCode: string;
  name: string;
  regionLabel: string;
  jiraIssueId?: string;
  jiraIssueKey?: string;
  jiraSummary?: string;
  territories: Territory[];
  channels: Channel[];
  windowStartIso: IsoDate;
  windowEndIso: IsoDate;
  mediaBudgetUsd: number;
  /** Optional explicit territory x channel media allocation for exact carve-out loss math. */
  sliceBudgets?: BudgetSlice[];
  deliverableIds: Id[];
  /** Upstream launch IDs whose date slips propagate downstream when cascadeDependents=true. */
  dependsOnLaunchIds: Id[];
  competitorCategories: CompetitorCategory[];
  /** Realistic unstructured agency amendment email seeded on hero launches for Rovo/MCP audit. */
  seededAgencyRiderText?: string;
  ownerDisplayName?: string;
  statusHint?: LaunchLifecycleHint;
}

export interface WorkflowGateWiringStatus {
  mode: 'AUTO_WIRED' | 'MANUAL_REQUIRED' | 'FALLBACK_DRIFT_ONLY';
  workflowName?: string;
  transitionName?: string;
  message: string;
  checkedAtIso: IsoTimestamp;
}

export interface CampaignSnapshot {
  campaignId: Id;
  name: string;
  description: string;
  presetId?: PresetId;
  projectKey: string;
  isExample: boolean;
  revision: number;
  stamp: string;
  /** Reference "today" ISO date used for deterministic headroom & expiry calculations. */
  referenceDateIso: IsoDate;
  brandCategories: CompetitorCategory[];
  assets: AtomicRightsAsset[];
  deliverables: CompositeDeliverable[];
  launches: CampaignLaunch[];
  workflowGateWiring?: WorkflowGateWiringStatus;
  updatedAtIso: IsoTimestamp;
  updatedByAccountId: string;
}

// ---------------------------------------------------------------------------
// Solver 1: 4D Containment, Interval & Exclusivity Proof Solver
// ---------------------------------------------------------------------------

export type RightsViolationKind =
  | 'UNKNOWN_MISSING_RELEASE'
  | 'LICENSE_REVOKED'
  | 'WINDOW_EXPIRED'
  | 'WINDOW_NOT_YET_ACTIVE'
  | 'TERRITORY_UNCOVERED'
  | 'CHANNEL_UNCOVERED'
  | 'EXCLUSIVITY_CLASH';

export interface RightsWitnessPath {
  launchId: Id;
  launchCode: string;
  deliverableChain: Id[];
  assetId: Id;
  assetCode: string;
  assetName: string;
  grantId?: Id;
  exclusivityId?: Id;
  formattedPath: string;
}

export interface RightsViolation {
  id: Id;
  kind: RightsViolationKind;
  severity: 'BLOCKING' | 'WARNING';
  launchId: Id;
  deliverableId: Id;
  assetId: Id;
  territory: Territory;
  channel: Channel;
  requiredStartIso: IsoDate;
  requiredEndIso: IsoDate;
  grantValidFromIso?: IsoDate;
  grantValidUntilIso?: IsoDate;
  uncoveredDays?: number;
  competitorName?: string;
  competitorCategory?: CompetitorCategory;
  reason: string;
  witness: RightsWitnessPath;
}

export interface MatrixCellStatus {
  territory: Territory;
  channel: Channel;
  state: ClearanceState;
  isCleared: boolean;
  earliestExpiryIso: IsoDate | null;
  headroomDays: number | null;
  blockingAssetIds: Id[];
  violationCount: number;
  mediaBudgetUsd: number;
}

export interface ClearanceCertificate {
  version: 'rw-cert-v1';
  campaignId: Id;
  launchId: Id;
  launchCode: string;
  jiraIssueKey?: string;
  snapshotRevision: number;
  evaluatedAtIso: IsoTimestamp;
  decision: 'CLEARED' | 'BLOCKED';
  clearanceState: ClearanceState;
  checkedAssetIds: Id[];
  violationCount: number;
  earliestExpiryIso: IsoDate | null;
  earliestExpiryMs: number | null;
  /** Deterministic canonical JSON string hashed to produce digestSha256 (browser-verifiable). */
  canonicalPayload: string;
  digestSha256: string;
}

export interface WorkflowGateProjection {
  launchAllowed: boolean;
  clearanceState: ClearanceState;
  reason: string;
  earliestExpiryIso: IsoDate | null;
  /** Epoch milliseconds of earliestExpiryIso (23:59:59.999Z) checked by rw-clearance-gate. */
  earliestExpiryMs: number | null;
  blockedAssetCount: number;
  mediaAtRiskUsd: number;
  hasExclusivityClash: boolean;
  certificateHash: string;
  snapshotRevision: number;
  projectedAtIso: IsoTimestamp;
}

export interface LaunchClearanceEvaluation {
  launchId: Id;
  launchCode: string;
  jiraIssueKey?: string;
  clearanceState: ClearanceState;
  isCleared: boolean;
  headroomDays: number | null;
  earliestExpiryIso: IsoDate | null;
  earliestExpiryMs: number | null;
  mediaBudgetUsd: number;
  mediaAtRiskUsd: number;
  referencedDeliverableIds: Id[];
  referencedAssetIds: Id[];
  blockedAssetIds: Id[];
  hasExclusivityClash: boolean;
  violations: RightsViolation[];
  warnings: RightsViolation[];
  matrixCells: MatrixCellStatus[];
  certificate: ClearanceCertificate;
  workflowGate: WorkflowGateProjection;
}

export interface AssetUsageRecord {
  assetId: Id;
  deliverableIds: Id[];
  launchIds: Id[];
  blockedLaunchIds: Id[];
  totalMediaUsd: number;
  mediaAtRiskUsd: number;
}

export interface CampaignClearanceSummary {
  campaignId: Id;
  snapshotRevision: number;
  evaluatedAtIso: IsoTimestamp;
  totalLaunchCount: number;
  clearedLaunchCount: number;
  blockedLaunchCount: number;
  expiringSoonLaunchCount: number;
  totalMediaBudgetUsd: number;
  protectedMediaUsd: number;
  mediaAtRiskUsd: number;
  hasAnyExclusivityClash: boolean;
  launchEvaluations: Record<Id, LaunchClearanceEvaluation>;
  assetUsageIndex: Record<Id, AssetUsageRecord>;
}

// ---------------------------------------------------------------------------
// Solver 2: Counterfactual Slip-Date & Revocation Blast-Radius Simulator
// ---------------------------------------------------------------------------

export interface DateSlipInput {
  launchId: Id;
  slipDays: number;
  cascadeDependents?: boolean;
  includeSwapPreview?: boolean;
}

export interface LaunchSlipDelta {
  launchId: Id;
  launchCode: string;
  jiraIssueKey?: string;
  beforeStartIso: IsoDate;
  beforeEndIso: IsoDate;
  afterStartIso: IsoDate;
  afterEndIso: IsoDate;
  cascadedFromLaunchId?: Id;
  beforeState: ClearanceState;
  afterState: ClearanceState;
  wasCleared: boolean;
  isClearedAfter: boolean;
  newlyBlocked: boolean;
  mediaBudgetUsd: number;
  newViolationCount: number;
  primaryWitnessPath: string;
  blockingAssetIds: Id[];
}

export interface TripwireAssetHit {
  assetId: Id;
  assetCode: string;
  assetName: string;
  expiryIso: IsoDate | null;
  triggeredLaunchIds: Id[];
  triggeredLaunchCodes: string[];
  exposedMediaUsd: number;
  primaryViolationKind: RightsViolationKind;
  witnessPath: string;
}

export interface SlipSimulationResult {
  campaignId: Id;
  snapshotRevision: number;
  anchorLaunchId: Id;
  anchorLaunchCode: string;
  slipDays: number;
  cascadeDependents: boolean;
  affectedLaunchIds: Id[];
  newlyBlockedLaunchIds: Id[];
  alreadyBlockedLaunchIds: Id[];
  stillClearedLaunchIds: Id[];
  totalMediaAtRiskUsd: number;
  newlyExposedMediaUsd: number;
  tripwireAssets: TripwireAssetHit[];
  launchDeltas: LaunchSlipDelta[];
  recommendedSwapPlan?: MinCostSwapPlan;
  summary: string;
}

export interface RevocationInput {
  assetId: Id;
  revokedTerritories?: Territory[];
  revokedChannels?: Channel[];
  effectiveFromIso?: IsoDate;
  revokeEntireAsset?: boolean;
  addedExclusivity?: ExclusivityRestriction;
  includeSwapPreview?: boolean;
}

export interface RevocationSimulationResult {
  campaignId: Id;
  snapshotRevision: number;
  assetId: Id;
  assetCode: string;
  assetName: string;
  revocationDescription: string;
  impactedDeliverableIds: Id[];
  newlyBlockedLaunchIds: Id[];
  totalBlockedLaunchIds: Id[];
  newlyExposedMediaUsd: number;
  totalMediaAtRiskUsd: number;
  launchDeltas: LaunchSlipDelta[];
  recommendedSwapPlan?: MinCostSwapPlan;
  summary: string;
}

// ---------------------------------------------------------------------------
// Solver 3: Exact Branch-and-Bound Min-Cost Swap & Territory Carve-Out
// ---------------------------------------------------------------------------

export interface AssetSwapSpec {
  fromAssetId: Id;
  fromAssetCode: string;
  fromAssetName: string;
  toAssetId: Id;
  toAssetCode: string;
  toAssetName: string;
  swapCostUsd: number;
  affectedDeliverableIds: Id[];
  restoredLaunchIds: Id[];
}

export interface SwapPlanResult {
  status: 'OPTIMAL' | 'FEASIBLE_UNPROVEN' | 'INFEASIBLE' | 'NO_ACTION_NEEDED';
  optimalityProven: boolean;
  exploredStates: number;
  swaps: AssetSwapSpec[];
  totalSwapCostUsd: number;
  restoredLaunchIds: Id[];
  remainingBlockedLaunchIds: Id[];
  mediaProtectedUsd: number;
  netSavingsUsd: number;
  roiMultiple: number | null;
  summary: string;
}

export interface TerritoryCarveOutSlice {
  launchId: Id;
  launchCode: string;
  territory: Territory;
  channel: Channel;
  mediaLossUsd: number;
  reason: string;
  blockingAssetIds: Id[];
}

export interface CarveOutPlanResult {
  status: 'OPTIMAL' | 'NO_ACTION_NEEDED' | 'INFEASIBLE';
  slices: TerritoryCarveOutSlice[];
  totalMediaLossUsd: number;
  preservedMediaUsd: number;
  summary: string;
}

export type RecommendedRemediationStrategy =
  | 'ASSET_SWAP'
  | 'TERRITORY_CARVE_OUT'
  | 'HYBRID'
  | 'RELEASE_VERIFICATION'
  | 'NO_ACTION_NEEDED'
  | 'INFEASIBLE';

export interface MinCostSwapPlan {
  campaignId: Id;
  snapshotRevision: number;
  targetLaunchIds: Id[];
  initialBlockedLaunchIds: Id[];
  initialMediaAtRiskUsd: number;
  bestSwapPlan: SwapPlanResult;
  bestCarveOutPlan: CarveOutPlanResult;
  recommendedStrategy: RecommendedRemediationStrategy;
  comparisonSummary: string;
}

// ---------------------------------------------------------------------------
// Solver 4: Structured Rights Rider Audit Solver
// ---------------------------------------------------------------------------

export type RightsRiderAmendmentKind =
  | 'EXTEND_WINDOW'
  | 'RESTRICT_WINDOW'
  | 'EXCLUDE_TERRITORY_CHANNEL'
  | 'REVOKE_ASSET'
  | 'ADD_EXCLUSIVITY'
  | 'REQUIRE_RELEASE_REVERIFICATION'
  | 'SLIP_LAUNCH_DATE';

export interface RightsRiderAmendment {
  id: Id;
  kind: RightsRiderAmendmentKind;
  clauseText: string;
  assetId?: Id;
  launchId?: Id;
  territories?: Territory[];
  channels?: Channel[];
  newValidFromIso?: IsoDate;
  newValidUntilIso?: IsoDate;
  slipDays?: number;
  competitorCategory?: CompetitorCategory;
  competitorName?: string;
}

export interface RightsRiderClauseFinding {
  amendmentId: Id;
  kind: RightsRiderAmendmentKind;
  applied: boolean;
  validationError?: string;
  clauseText: string;
  impactedLaunchIds: Id[];
  newlyBlockedLaunchIds: Id[];
  exposedMediaUsd: number;
}

export interface RightsRiderAuditResult {
  campaignId: Id;
  snapshotRevision: number;
  launchKeyOrId?: string;
  riderSourceText: string;
  validClauseCount: number;
  unparsedOrInvalidClauseCount: number;
  clauseFindings: RightsRiderClauseFinding[];
  beforeClearedLaunchCount: number;
  afterClearedLaunchCount: number;
  beforeMediaAtRiskUsd: number;
  afterMediaAtRiskUsd: number;
  deltaMediaAtRiskUsd: number;
  newlyBlockedLaunchIds: Id[];
  newlyClearedLaunchIds: Id[];
  launchDeltas: LaunchSlipDelta[];
  recommendedSwapPlan?: MinCostSwapPlan;
  summary: string;
}

// ---------------------------------------------------------------------------
// Tamper-Evident SHA-256 Audit Ledger, Replay & Staged Remediation Drafts
// ---------------------------------------------------------------------------

export type AuditActionType =
  | 'CAMPAIGN_SEEDED'
  | 'LAUNCH_BOUND'
  | 'LAUNCH_UNBOUND'
  | 'LAUNCH_DATES_UPDATED'
  | 'ASSET_SWAPPED'
  | 'RELEASE_VERIFIED'
  | 'RIDER_AUDITED'
  | 'DRAFT_STAGED'
  | 'DRAFT_APPLIED'
  | 'DRAFT_DISMISSED'
  | 'DRIFT_DETECTED'
  | 'WORKFLOW_GATE_WIRED';

export interface AuditEventDelta {
  entityKind: 'CAMPAIGN' | 'LAUNCH' | 'DELIVERABLE' | 'ASSET' | 'DRAFT' | 'JIRA_ISSUE';
  entityId: Id;
  field: string;
  before?: string;
  after?: string;
}

export interface AuditEventRecord {
  sequence: number;
  timestampIso: IsoTimestamp;
  actorAccountId: string;
  actorDisplayName: string;
  actionType: AuditActionType;
  summary: string;
  snapshotRevision: number;
  previousHash: string;
  eventHash: string;
  deltas: AuditEventDelta[];
  /** Optional snapshot state for instant deterministic Time-Travel Replay. */
  snapshotAfter?: CampaignSnapshot;
}

export interface LedgerVerificationResult {
  campaignId: Id;
  valid: boolean;
  checkedEventCount: number;
  headEventHash: string;
  failures: Array<{
    sequence: number;
    reason: string;
    expectedHash?: string;
    actualHash?: string;
  }>;
}

export interface ReplayFrame {
  campaignId: Id;
  sequence: number;
  totalEvents: number;
  event: AuditEventRecord;
  snapshot: CampaignSnapshot;
  clearanceSummary: CampaignClearanceSummary;
}

export type RemediationType =
  | 'ASSET_SWAP'
  | 'TERRITORY_CARVE_OUT'
  | 'RELEASE_VERIFICATION'
  | 'DATE_ADJUSTMENT';

export type DraftVerificationMode =
  | 'SWAP_OPTIMAL_VERIFIED'
  | 'CARVE_OUT_VERIFIED'
  | 'RELEASE_CHECKLIST'
  | 'ADVISORY_ONLY'
  | 'REFUSED';

export interface StagedRemediationDraft {
  draftId: Id;
  campaignId: Id;
  status: 'PENDING' | 'APPLIED' | 'DISMISSED' | 'REJECTED';
  remediationType: RemediationType;
  verificationMode: DraftVerificationMode;
  executable: boolean;
  rationale: string;
  issueKey?: string;
  targetLaunchIds: Id[];
  swaps: AssetSwapSpec[];
  carveOuts: TerritoryCarveOutSlice[];
  releaseAssetIds: Id[];
  totalSwapCostUsd: number;
  mediaProtectedUsd: number;
  pinnedSnapshotRevision: number;
  stagedByAccountId: string;
  stagedByDisplayName: string;
  stagedAtIso: IsoTimestamp;
  resolvedAtIso?: IsoTimestamp;
  resolvedByDisplayName?: string;
}

export interface DriftAlertSummary {
  eventSequence: number;
  eventHash: string;
  issueKey: string;
  launchId?: Id;
  launchCode?: string;
  driftKind: 'DUE_DATE_SLIP' | 'STATUS_UNVERIFIED_TRANSITION' | 'RELEASE_EXPIRED';
  jiraStatusName?: string;
  jiraDueDate?: string | null;
  clearanceState?: ClearanceState;
  mediaAtRiskUsd: number;
  summary: string;
  detectedAtIso: IsoTimestamp;
}
