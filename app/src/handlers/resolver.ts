import Resolver from '@forge/resolver';
import { toResolverError } from '../services/authErrors';
import { RightsCommandService } from '../services/rightsCommandService';
import {
  RESOLVER_METHODS,
  type ResolverMethodMap,
  type ResolverMethodName,
  type ResolverResponse,
} from './resolverContract';

type ResolverDispatchTable = {
  [K in ResolverMethodName]: (
    req: ResolverMethodMap[K]['req'],
  ) => Promise<ResolverMethodMap[K]['res']>;
};

export function createResolverDispatch(service: RightsCommandService): ResolverDispatchTable {
  return {
    getBootstrap: (req) => service.getBootstrap(req ?? {}),
    listCompatibleProjects: (req) => service.listCompatibleProjects(req ?? {}),
    getCampaignState: (req) => service.getCampaignState(req),
    evaluateLaunch: (req) => service.evaluateLaunch(req),
    simulateDateSlip: (req) => service.simulateDateSlip(req),
    simulateRevocation: (req) => service.simulateRevocation(req),
    computeMinCostSwap: (req) => service.computeMinCostSwap(req),
    applyAssetSwap: (req) => service.applyAssetSwap(req),
    auditRightsRider: (req) => service.auditRightsRider(req),
    recordReleaseVerification: (req) => service.recordReleaseVerification(req),
    updateLaunchDates: (req) => service.updateLaunchDates(req),
    seedPresetCampaign: (req) => service.seedPresetCampaign(req),
    resetDemoSite: (req) => service.resetDemoSite(req),
    getAuditLedger: (req) => service.getAuditLedger(req),
    getReplayFrame: (req) => service.getReplayFrame(req),
    verifyAuditChain: (req) => service.verifyAuditChain(req),
    stageRemediationDraft: (req) => service.stageRemediationDraft(req),
    applyStagedDraft: (req) => service.applyStagedDraft(req),
    testMcpTool: (req) => service.testMcpTool(req),
    bindJiraIssue: (req) => service.bindJiraIssue(req),
    unbindJiraIssue: (req) => service.unbindJiraIssue(req),
    searchJiraIssues: (req) => service.searchJiraIssues(req),
    getCampaignHeadStatus: (req) => service.getCampaignHeadStatus(req),
    primeUserConsent: () => service.primeUserConsent(),
    exportClearancePacket: (req) => service.exportClearancePacket(req),
  };
}

export async function invokeResolverMethod<K extends ResolverMethodName>(
  dispatch: ResolverDispatchTable,
  method: K,
  payload: ResolverMethodMap[K]['req'],
): Promise<ResolverResponse<ResolverMethodMap[K]['res']>> {
  try {
    const fn = dispatch[method];
    const data = await fn(payload);
    return { ok: true, data };
  } catch (err) {
    return toResolverError(err);
  }
}

export function createForgeResolver(service: RightsCommandService) {
  const resolver = new Resolver();
  const dispatch = createResolverDispatch(service);

  for (const method of Object.values(RESOLVER_METHODS) as ResolverMethodName[]) {
    resolver.define(method, async ({ payload }) =>
      invokeResolverMethod(dispatch, method, (payload ?? {}) as never),
    );
  }

  return {
    resolver,
    dispatch,
    handler: resolver.getDefinitions(),
  };
}
