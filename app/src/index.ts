import { createRightsActions } from './actions/rightsActions';
import { createIssueContextStatusHandler } from './handlers/issueContextStatus';
import { createIssueUpdatedTriggerHandler } from './handlers/issueTrigger';
import {
  createJqlRightsBlockedLaunchesHandler,
  createJqlRightsUsingAssetHandler,
} from './handlers/jqlFunctions';
import { createForgeResolver } from './handlers/resolver';
import { JiraAdapter } from './services/jiraAdapter';
import { RightsCommandService } from './services/rightsCommandService';
import { RightsStore } from './storage/rightsStore';

// Production Forge runtime singletons (NEVER imports test-only drivers)
const store = new RightsStore();
const jira = new JiraAdapter();
const service = new RightsCommandService(store, jira);
const actions = createRightsActions(service);
service.setMcpExecutor(actions.executeToolByKey);

const forgeResolver = createForgeResolver(service);

// 1. Custom UI & Automation Config Resolver (25 RPC operations)
export const resolverHandler = forgeResolver.handler;

// 2. Dynamic 5-Tier Issue Context Lozenge
export const issueContextStatusHandler = createIssueContextStatusHandler(jira);

// 3. Native Jira JQL Functions
export const jqlRightsBlockedLaunchesHandler = createJqlRightsBlockedLaunchesHandler(store);
export const jqlRightsUsingAssetHandler = createJqlRightsUsingAssetHandler(store);

// 4. Changelog-Filtered Jira Issue Drift Trigger
export const issueUpdatedTriggerHandler = createIssueUpdatedTriggerHandler({ store });

// 5. All 8 Shared Deterministic Actions (Rovo Agent + Rovo Skill + Forge MCP + Automation)
export const listCampaignsAction = actions.listCampaignsAction;
export const evaluateLaunchClearanceAction = actions.evaluateLaunchClearanceAction;
export const simulateDateSlipAction = actions.simulateDateSlipAction;
export const computeMinCostSwapAction = actions.computeMinCostSwapAction;
export const auditRightsRiderAction = actions.auditRightsRiderAction;
export const inspectAssetBlastRadiusAction = actions.inspectAssetBlastRadiusAction;
export const inspectAuditForensicsAction = actions.inspectAuditForensicsAction;
export const stageClearanceRemediationAction = actions.stageClearanceRemediationAction;
