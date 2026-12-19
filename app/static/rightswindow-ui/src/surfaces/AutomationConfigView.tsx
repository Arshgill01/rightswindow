import React, { useState } from 'react';
import { submitViewPayload, type ThemeMode } from '../bridge';
import { IconBrandGrid, IconShieldCheck, IconTheme } from '../components/Icons';

export interface AutomationActionSpec {
  key: string;
  name: string;
  entityName: string;
  smartPrefix: string;
  description: string;
  fields: Array<{
    name: string;
    label: string;
    defaultValue: string;
    helper: string;
  }>;
  outputs: Array<{
    field: string;
    description: string;
  }>;
}

const AUTOMATION_GET_ACTIONS: AutomationActionSpec[] = [
  {
    key: 'list-campaigns',
    name: 'List RightsWindow Campaigns',
    entityName: 'CampaignList',
    smartPrefix: 'getRightswindowCampaignList',
    description:
      'Lists accessible campaigns with cleared/blocked launch counts and total media spend at risk.',
    fields: [
      {
        name: 'projectKey',
        label: 'Jira Project Key (Optional)',
        defaultValue: '{{project.key}}',
        helper: 'Leave empty for all projects or pass {{project.key}}.',
      },
    ],
    outputs: [
      { field: 'campaignCount', description: 'Number of accessible campaigns' },
      { field: 'activeCampaignId', description: 'Default active campaign ID' },
      { field: 'totalMediaAtRiskUsd', description: 'Sum of blocked media spend in USD' },
      { field: 'summary', description: 'Multi-campaign clearance rollup brief' },
    ],
  },
  {
    key: 'evaluate-launch-clearance',
    name: 'Evaluate 4D Launch Rights Clearance',
    entityName: 'Clearance',
    smartPrefix: 'getRightswindowClearance',
    description:
      'Evaluates a Jira launch ticket against the 4D containment solver and emits a SHA-256 ClearanceCertificate.',
    fields: [
      {
        name: 'issueKeyOrLaunchId',
        label: 'Jira Issue Key or Launch ID',
        defaultValue: '{{issue.key}}',
        helper: 'Supports Jira smart values such as {{issue.key}} or explicit MKT-104.',
      },
      {
        name: 'campaignId',
        label: 'Campaign ID (Optional)',
        defaultValue: '',
        helper: 'Auto-inferred from bound Jira issue when omitted.',
      },
    ],
    outputs: [
      { field: 'clearanceState', description: 'Deterministic 4D clearance state' },
      { field: 'isCleared', description: 'Boolean true when all 4D proofs pass' },
      { field: 'mediaBudgetUsd', description: 'Total launch media budget in USD' },
      { field: 'mediaAtRiskUsd', description: 'Exposed media budget in USD' },
      { field: 'blockedAssetIds', description: 'Comma-separated blocking asset IDs' },
      { field: 'earliestExpiryIso', description: 'Earliest covering license expiry (YYYY-MM-DD)' },
      { field: 'primaryWitnessPath', description: 'Launch -> Deliverable -> Asset witness path' },
      { field: 'certificateHash', description: 'SHA-256 ClearanceCertificate digest' },
      { field: 'snapshotRevision', description: 'Authoritative snapshot revision' },
    ],
  },
  {
    key: 'simulate-date-slip',
    name: 'Simulate Launch Slip & Rights Tripwires',
    entityName: 'SlipSim',
    smartPrefix: 'getRightswindowSlipSim',
    description:
      'Runs counterfactual date-slip propagation to catch rights-expiry tripwires before moving launch dates.',
    fields: [
      {
        name: 'issueKeyOrLaunchId',
        label: 'Anchor Launch Issue Key',
        defaultValue: '{{issue.key}}',
        helper: 'Issue key whose due date is slipping (e.g. {{issue.key}}).',
      },
      {
        name: 'slipDays',
        label: 'Slip Days',
        defaultValue: '6',
        helper: 'Signed integer day shift (e.g. 6 for +6 days).',
      },
      {
        name: 'cascadeDependents',
        label: 'Cascade Dependent Regional Launches',
        defaultValue: 'true',
        helper: 'true to propagate slip across downstream launches.',
      },
    ],
    outputs: [
      { field: 'newlyBlockedCount', description: 'Count of newly blocked launches' },
      { field: 'newlyBlockedLaunchKeys', description: 'Comma-separated newly blocked keys' },
      { field: 'newlyExposedMediaUsd', description: 'Incremental media spend exposed in USD' },
      { field: 'totalMediaAtRiskUsd', description: 'Total campaign media at risk after slip' },
      { field: 'tripwireAssetIds', description: 'Assets whose expiry cliff snapped' },
      { field: 'primaryWitnessPath', description: 'Highest-impact tripwire witness path' },
      { field: 'recommendedSwapSummary', description: 'Optimal min-cost replacement summary' },
      { field: 'snapshotRevision', description: 'Snapshot revision simulated' },
    ],
  },
  {
    key: 'compute-min-cost-swap',
    name: 'Compute Minimum-Cost Swap & Carve-Out',
    entityName: 'SwapPlan',
    smartPrefix: 'getRightswindowSwapPlan',
    description:
      'Runs exact Branch-and-Bound optimization comparing pre-cleared backup swaps vs territory carve-out.',
    fields: [
      {
        name: 'slipLaunchKeyOrId',
        label: 'Optional Slipped Launch Key',
        defaultValue: '{{issue.key}}',
        helper: 'Optional launch key for counterfactual slip optimization.',
      },
      {
        name: 'slipDays',
        label: 'Optional Slip Days',
        defaultValue: '6',
        helper: 'Optional slip days paired with launch key.',
      },
      {
        name: 'maxBudgetUsd',
        label: 'Max Swap Budget USD (Optional)',
        defaultValue: '5000',
        helper: 'Upper licensing budget cap in USD.',
      },
    ],
    outputs: [
      { field: 'status', description: 'OPTIMAL, INFEASIBLE, or NO_ACTION_NEEDED' },
      { field: 'optimalityProven', description: 'True when global minimum swap cost proven' },
      { field: 'recommendedStrategy', description: 'ASSET_SWAP or TERRITORY_CARVE_OUT' },
      { field: 'swapActionsSummary', description: 'Optimal swap list (e.g. AUD-12 -> AUD-19)' },
      { field: 'totalSwapCostUsd', description: 'Incremental swap cost in USD' },
      { field: 'mediaProtectedUsd', description: 'Total media spend protected in USD' },
      { field: 'carveOutMediaLossUsd', description: 'Media lost under $0 territory carve-out' },
      { field: 'comparisonSummary', description: 'Executive ROI comparison brief' },
      { field: 'snapshotRevision', description: 'Snapshot revision optimized' },
    ],
  },
  {
    key: 'audit-rights-rider',
    name: 'Audit Structured Rights Rider Amendments',
    entityName: 'RiderAudit',
    smartPrefix: 'getRightswindowRiderAudit',
    description:
      'Audits structured 4D rider amendments extracted from an agency email and computes post-rider breakage.',
    fields: [
      {
        name: 'launchKeyOrId',
        label: 'Launch Issue Key',
        defaultValue: '{{issue.key}}',
        helper: 'Jira ticket where the agency rider arrived.',
      },
      {
        name: 'riderSummary',
        label: 'Agency Rider Excerpt',
        defaultValue: '{{comment.body}}',
        helper: 'Comment body or custom field containing agency amendment text.',
      },
      {
        name: 'amendmentsJson',
        label: 'Structured Amendments JSON',
        defaultValue: '[{"id":"c1","kind":"RESTRICT_WINDOW","assetId":"AUD-12","newValidUntilIso":"2026-01-09","clauseText":"Shorten EMEA window"}]',
        helper: 'JSON array of structured RightsRiderAmendment deltas.',
      },
    ],
    outputs: [
      { field: 'validClauseCount', description: 'Count of valid clauses applied' },
      { field: 'unparsedOrInvalidClauseCount', description: 'Count of rejected clauses' },
      { field: 'newlyBlockedLaunchKeys', description: 'Launches broken by rider' },
      { field: 'deltaMediaAtRiskUsd', description: 'Net change in exposed media USD' },
      { field: 'afterMediaAtRiskUsd', description: 'Total media at risk post-rider' },
      { field: 'recommendedSwapSummary', description: 'Optimal replacement swap plan' },
      { field: 'summary', description: 'Legal clearance & media-protection brief' },
      { field: 'snapshotRevision', description: 'Snapshot revision audited' },
    ],
  },
  {
    key: 'inspect-asset-blast-radius',
    name: 'Inspect Atomic Asset Blast Radius',
    entityName: 'BlastRadius',
    smartPrefix: 'getRightswindowBlastRadius',
    description:
      'Inspects every deliverable and regional Jira launch depending on an atomic licensed asset.',
    fields: [
      {
        name: 'assetId',
        label: 'Atomic Asset ID',
        defaultValue: 'AUD-12',
        helper: 'Asset code such as AUD-12, VO-04, or LOGO-07.',
      },
      {
        name: 'revokedTerritory',
        label: 'Optional Revoked Territory',
        defaultValue: 'DACH',
        helper: 'US, UK, EU, DACH, APAC, or GLOBAL.',
      },
      {
        name: 'revokedChannel',
        label: 'Optional Revoked Channel',
        defaultValue: 'PAID_SOCIAL',
        helper: 'WEB, PAID_SOCIAL, BROADCAST, PRINT, or OOH.',
      },
    ],
    outputs: [
      { field: 'assetId', description: 'Inspected asset code' },
      { field: 'releaseStatus', description: 'Current release attestation state' },
      { field: 'impactedDeliverableIds', description: 'Composite deliverables referencing asset' },
      { field: 'impactedLaunchKeys', description: 'Regional launch keys using asset' },
      { field: 'totalMediaExposureUsd', description: 'Total media spend across using launches' },
      { field: 'newlyBlockedIfRevokedCount', description: 'Launches newly blocked if revoked' },
      { field: 'recommendedSwapSummary', description: 'Verified pre-cleared replacement' },
      { field: 'summary', description: 'Human-readable blast-radius verdict' },
      { field: 'snapshotRevision', description: 'Snapshot revision inspected' },
    ],
  },
  {
    key: 'inspect-audit-forensics',
    name: 'Inspect Clearance Audit Forensics',
    entityName: 'Forensics',
    smartPrefix: 'getRightswindowForensics',
    description:
      'Verifies the tamper-evident SHA-256 hash chain and lists active Jira due-date slip drift alarms.',
    fields: [
      {
        name: 'issueKey',
        label: 'Optional Jira Issue Key Filter',
        defaultValue: '{{issue.key}}',
        helper: 'Filter drift alarms to a single launch issue or leave blank.',
      },
      {
        name: 'maxEvents',
        label: 'Max Recent Events (1-25)',
        defaultValue: '10',
        helper: 'Number of recent SHA-256 audit events to summarize.',
      },
    ],
    outputs: [
      { field: 'campaignId', description: 'Audited campaign ID' },
      { field: 'chainValid', description: 'True when every SHA-256 link verifies' },
      { field: 'checkedEventCount', description: 'Total events verified in chain' },
      { field: 'headEventHash', description: 'Current ledger head SHA-256 digest' },
      { field: 'activeDriftAlarmCount', description: 'Active Jira drift alarm count' },
      { field: 'driftIssueKeys', description: 'Drifting Jira issue keys' },
      { field: 'failureSummary', description: 'Verification failure details (empty when valid)' },
      { field: 'recentEventSummary', description: 'Redacted recent audit trail summary' },
      { field: 'summary', description: 'One-line forensic clearance verdict' },
      { field: 'snapshotRevision', description: 'Snapshot revision audited' },
    ],
  },
];

export interface AutomationConfigViewProps {
  initialActionKey?: string;
  initialConfig?: Record<string, unknown>;
  theme: ThemeMode;
  onToggleTheme: () => void;
}

export function AutomationConfigView({
  initialActionKey = 'evaluate-launch-clearance',
  initialConfig,
  theme,
  onToggleTheme,
}: AutomationConfigViewProps) {
  const [selectedKey, setSelectedKey] = useState<string>(
    AUTOMATION_GET_ACTIONS.some((a) => a.key === initialActionKey)
      ? initialActionKey
      : 'evaluate-launch-clearance',
  );

  const activeSpec =
    AUTOMATION_GET_ACTIONS.find((a) => a.key === selectedKey) ?? AUTOMATION_GET_ACTIONS[1];

  const [formState, setFormState] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const action of AUTOMATION_GET_ACTIONS) {
      for (const f of action.fields) {
        const key = `${action.key}::${f.name}`;
        const existing = initialConfig?.[f.name];
        map[key] = existing !== undefined ? String(existing) : f.defaultValue;
      }
    }
    return map;
  });

  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: Record<string, unknown> = {};
    for (const f of activeSpec.fields) {
      const val = formState[`${activeSpec.key}::${f.name}`] ?? '';
      if (val !== '') {
        payload[f.name] = val;
      }
    }
    const sent = await submitViewPayload(payload);
    if (!sent) {
      setSavedMsg(`Validated rule inputs for ${activeSpec.name} (${activeSpec.key}).`);
    }
  };

  const copySmartValue = (sv: string) => {
    navigator.clipboard?.writeText(sv).catch(() => {});
    setCopiedToken(sv);
    setTimeout(() => setCopiedToken(null), 2000);
  };

  return (
    <section className="rw-surface-container" data-testid="automation-config-surface">
      <form className="rw-panel" onSubmit={handleSave}>
        <div className="rw-panel-header">
          <div className="rw-row-wrap">
            <span className="rw-brand-mark">
              <IconBrandGrid size={14} />
            </span>
            <div className="rw-panel-title-group">
              <span className="rw-kicker">
                Jira Automation Action Provider · rightswindow-automation-provider
              </span>
              <h1 className="rw-panel-title">{activeSpec.name}</h1>
            </div>
          </div>

          <div className="rw-row-wrap">
            <select
              className="rw-select"
              aria-label="Select RightsWindow Automation GET action"
              data-testid="automation-action-picker"
              value={selectedKey}
              onChange={(e) => {
                setSelectedKey(e.target.value);
                setSavedMsg(null);
              }}
            >
              {AUTOMATION_GET_ACTIONS.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.name} ({a.key})
                </option>
              ))}
            </select>

            <button
              type="button"
              className="rw-btn rw-btn-xs"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
            >
              <IconTheme size={13} />
            </button>
          </div>
        </div>

        <div className="rw-panel-body rw-split-2col">
          {/* Left Column: Rule Inputs */}
          <div className="rw-stack-md">
            <p className="rw-secondary">{activeSpec.description}</p>

            {activeSpec.fields.map((field) => {
              const mapKey = `${activeSpec.key}::${field.name}`;
              return (
                <div key={field.name} className="rw-field">
                  <label htmlFor={`rw-auto-${field.name}`} className="rw-label">
                    {field.label}
                  </label>
                  <input
                    id={`rw-auto-${field.name}`}
                    type="text"
                    className="rw-input rw-mono"
                    value={formState[mapKey] ?? ''}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, [mapKey]: e.target.value }))
                    }
                  />
                  <span className="rw-muted">{field.helper}</span>
                </div>
              );
            })}

            {savedMsg && (
              <div className="rw-roi-banner" role="status" data-testid="automation-saved-banner">
                <div className="rw-row-wrap">
                  <IconShieldCheck size={14} />
                  <span>{savedMsg}</span>
                </div>
              </div>
            )}

            <div>
              <button
                type="submit"
                className="rw-btn rw-btn-primary"
                data-testid="automation-save-btn"
              >
                Save Automation Action Inputs
              </button>
            </div>
          </div>

          {/* Right Column: Exact {{getRightswindow*}} Smart Values Reference */}
          <div className="rw-stack-sm">
            <div className="rw-row-between">
              <span className="rw-kicker">
                Downstream Smart Values (<code>{`{{${activeSpec.smartPrefix}.*}}`}</code>)
              </span>
              {copiedToken && (
                <span className="rw-badge rw-badge-cleared">Copied {copiedToken}</span>
              )}
            </div>

            <div className="rw-cert-box" data-testid="automation-smart-values-box">
              {activeSpec.outputs.map((out) => {
                const token = `{{${activeSpec.smartPrefix}.${out.field}}}`;
                return (
                  <div key={out.field} className="rw-row-between">
                    <div>
                      <code className="rw-mono">{token}</code>
                      <div className="rw-muted">{out.description}</div>
                    </div>
                    <button
                      type="button"
                      className="rw-btn rw-btn-xs"
                      onClick={() => copySmartValue(token)}
                    >
                      Copy
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </form>
    </section>
  );
}
