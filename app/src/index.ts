import Resolver from '@forge/resolver';
import { RESOLVER_METHODS, type ResolverErrorPayload } from './handlers/resolverContract';

const resolver = new Resolver();

const notImplemented = (method: string): ResolverErrorPayload => ({
  ok: false,
  code: 'INTERNAL_ERROR',
  message: `RightsWindow Wave 0 stub: ${method} awaits Wave 1 rw-forge-backend implementation.`,
});

for (const method of Object.values(RESOLVER_METHODS)) {
  resolver.define(method, async () => notImplemented(method));
}

export const resolverHandler = resolver.getDefinitions();

export const issueContextStatusHandler = async () => ({
  status: {
    type: 'lozenge',
    value: { label: 'CLEARANCE', type: 'inprogress' },
  },
});

export const jqlRightsBlockedLaunchesHandler = async () => ({
  jql: 'issuekey in ()',
});

export const jqlRightsUsingAssetHandler = async () => ({
  jql: 'issuekey in ()',
});

export const issueUpdatedTriggerHandler = async () => ({ ok: true });

export const listCampaignsAction = async () => ({
  campaignCount: 0,
  activeCampaignId: '',
  totalMediaAtRiskUsd: 0,
  summary: 'RightsWindow Wave 0 stub: no campaigns seeded yet.',
});

export const evaluateLaunchClearanceAction = async () => ({
  clearanceState: 'UNKNOWN_MISSING_RELEASE',
  isCleared: false,
  mediaBudgetUsd: 0,
  mediaAtRiskUsd: 0,
  blockedAssetIds: '',
  earliestExpiryIso: '',
  primaryWitnessPath: '',
  certificateHash: '',
  snapshotRevision: 0,
});

export const simulateDateSlipAction = async () => ({
  newlyBlockedCount: 0,
  newlyBlockedLaunchKeys: '',
  newlyExposedMediaUsd: 0,
  totalMediaAtRiskUsd: 0,
  tripwireAssetIds: '',
  primaryWitnessPath: '',
  recommendedSwapSummary: '',
  snapshotRevision: 0,
});

export const computeMinCostSwapAction = async () => ({
  status: 'NO_ACTION_NEEDED',
  optimalityProven: true,
  recommendedStrategy: 'NO_ACTION_NEEDED',
  swapActionsSummary: '',
  totalSwapCostUsd: 0,
  mediaProtectedUsd: 0,
  carveOutMediaLossUsd: 0,
  comparisonSummary: '',
  snapshotRevision: 0,
});

export const auditRightsRiderAction = async () => ({
  validClauseCount: 0,
  unparsedOrInvalidClauseCount: 0,
  newlyBlockedLaunchKeys: '',
  deltaMediaAtRiskUsd: 0,
  afterMediaAtRiskUsd: 0,
  recommendedSwapSummary: '',
  summary: 'RightsWindow Wave 0 stub.',
  snapshotRevision: 0,
});

export const inspectAssetBlastRadiusAction = async () => ({
  assetId: '',
  releaseStatus: 'UNSIGNED',
  impactedDeliverableIds: '',
  impactedLaunchKeys: '',
  totalMediaExposureUsd: 0,
  newlyBlockedIfRevokedCount: 0,
  recommendedSwapSummary: '',
  summary: 'RightsWindow Wave 0 stub.',
  snapshotRevision: 0,
});

export const inspectAuditForensicsAction = async () => ({
  campaignId: '',
  chainValid: true,
  checkedEventCount: 0,
  headEventHash: '',
  activeDriftAlarmCount: 0,
  driftIssueKeys: '',
  failureSummary: '',
  recentEventSummary: '',
  summary: 'RightsWindow Wave 0 stub.',
  snapshotRevision: 0,
});

export const stageClearanceRemediationAction = async () => ({
  staged: false,
  draftId: '',
  status: 'REJECTED',
  executable: false,
  verificationMode: 'REFUSED',
  totalSwapCostUsd: 0,
  mediaProtectedUsd: 0,
  reason: 'RightsWindow Wave 0 stub.',
  snapshotRevision: 0,
});
