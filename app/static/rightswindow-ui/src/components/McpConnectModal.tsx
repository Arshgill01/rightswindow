import React, { useState } from 'react';
import {
  MCP_TOOL_KEYS,
  type McpToolKey,
  type McpToolTestResult,
  type PrimeUserConsentResponse,
} from '../../../../src/handlers/resolverContract';
import { callResolver } from '../bridge';
import { IconShieldCheck } from './Icons';

const DEFAULT_MCP_URL = 'https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467';

type ClientTab = 'claude' | 'cursor' | 'codex';

const DEFAULT_TOOL_INPUTS: Record<McpToolKey, Record<string, unknown>> = {
  'list-campaigns': {
    projectKey: 'MKT',
  },
  'evaluate-launch-clearance': {
    issueKeyOrLaunchId: 'MKT-104',
  },
  'simulate-date-slip': {
    issueKeyOrLaunchId: 'MKT-104',
    slipDays: 6,
    cascadeDependents: true,
  },
  'compute-min-cost-swap': {
    slipLaunchKeyOrId: 'MKT-104',
    slipDays: 6,
  },
  'audit-rights-rider': {
    launchKeyOrId: 'MKT-104',
    riderSummary: 'Shorten AUD-12 EU/DACH Paid Social expiry from 2026-01-14 to 2026-01-09.',
  },
  'inspect-asset-blast-radius': {
    assetId: 'AUD-12',
    revokedTerritory: 'DACH',
    revokedChannel: 'PAID_SOCIAL',
  },
  'inspect-audit-forensics': {
    maxEvents: 10,
  },
  'stage-clearance-remediation': {
    remediationType: 'ASSET_SWAP',
    fromAssetId: 'AUD-12',
    toAssetId: 'AUD-19',
    issueKey: 'MKT-104',
    confirmStage: true,
    rationale: 'Swap AUD-12 -> AUD-19 ($1,200) to protect $1.4M across 4 EMEA launches.',
  },
};

export interface McpConnectModalProps {
  mcpEndpointUrl?: string;
  appAri?: string;
  activeCampaignId?: string;
  activeProjectKey?: string;
  defaultIssueKey?: string;
  onClose: () => void;
  onDraftStaged?: () => Promise<void>;
}

export function McpConnectModal({
  mcpEndpointUrl = DEFAULT_MCP_URL,
  appAri = 'ari:cloud:ecosystem::app/d5449982-8f49-4701-801b-8834c0311467',
  activeCampaignId,
  activeProjectKey,
  defaultIssueKey,
  onClose,
  onDraftStaged,
}: McpConnectModalProps) {
  const buildInputsForTool = (tool: McpToolKey): Record<string, unknown> => {
    const projectKey = activeProjectKey || 'MKT';
    const issueKey = defaultIssueKey || 'MKT-104';
    const base: Record<string, unknown> = { ...DEFAULT_TOOL_INPUTS[tool] };
    if (activeCampaignId && tool !== 'list-campaigns') {
      base.campaignId = activeCampaignId;
    }
    if ('projectKey' in base) base.projectKey = projectKey;
    if ('issueKeyOrLaunchId' in base) base.issueKeyOrLaunchId = issueKey;
    if ('slipLaunchKeyOrId' in base) base.slipLaunchKeyOrId = issueKey;
    if ('launchKeyOrId' in base) base.launchKeyOrId = issueKey;
    if ('issueKey' in base) base.issueKey = issueKey;
    return base;
  };

  const [clientTab, setClientTab] = useState<ClientTab>('claude');
  const [consentStatus, setConsentStatus] = useState<PrimeUserConsentResponse | null>(null);
  const [consentBusy, setConsentBusy] = useState(false);

  const [selectedTool, setSelectedTool] = useState<McpToolKey>('simulate-date-slip');
  const [payloadText, setPayloadText] = useState<string>(() =>
    JSON.stringify(buildInputsForTool('simulate-date-slip'), null, 2),
  );
  const [testResult, setTestResult] = useState<McpToolTestResult | null>(null);
  const [testBusy, setTestBusy] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  const getClientConfigSnippet = (tab: ClientTab): string => {
    if (tab === 'claude') {
      return `claude mcp add --transport http rightswindow ${mcpEndpointUrl}`;
    }
    if (tab === 'cursor') {
      return JSON.stringify(
        {
          mcpServers: {
            rightswindow: {
              url: mcpEndpointUrl,
            },
          },
        },
        null,
        2,
      );
    }
    return `codex mcp add rightswindow --url "${mcpEndpointUrl}"`;
  };

  const handlePrimeConsent = async () => {
    setConsentBusy(true);
    try {
      const res = await callResolver('primeUserConsent', {});
      setConsentStatus(res);
    } finally {
      setConsentBusy(false);
    }
  };

  const handleSelectTool = (nextTool: McpToolKey) => {
    setSelectedTool(nextTool);
    setPayloadText(JSON.stringify(buildInputsForTool(nextTool), null, 2));
    setTestError(null);
  };

  const handleRunLiveTool = async () => {
    setTestBusy(true);
    setTestError(null);
    try {
      const parsed = JSON.parse(payloadText) as Record<string, unknown>;
      const res = await callResolver('testMcpTool', {
        toolKey: selectedTool,
        inputs: parsed,
      });
      setTestResult(res);
      if (selectedTool === 'stage-clearance-remediation') {
        await onDraftStaged?.();
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestBusy(false);
    }
  };

  const handleCopy = (label: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedNotice(`Copied ${label}`);
    setTimeout(() => setCopiedNotice(null), 2200);
  };

  return (
    <div
      className="rw-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="3-Minute Atlassian Forge MCP Verification Console"
      data-testid="mcp-connect-modal"
    >
      <div className="rw-modal-dialog">
        <div className="rw-panel-header">
          <div className="rw-panel-title-group">
            <span className="rw-kicker">Best App with Atlassian MCP · OAuth 2.1 Zero-Key Endpoint</span>
            <h2 className="rw-panel-title">
              3-Step Forge Remote MCP Console &amp; Live Tool Payload Tester
            </h2>
          </div>
          <button
            type="button"
            className="rw-btn rw-btn-xs"
            data-testid="btn-close-mcp-modal"
            onClick={onClose}
          >
            Close ×
          </button>
        </div>

        <div className="rw-panel-body rw-stack-md">
          {/* Step 1: Exact admin.atlassian.com per-site Forge tool exposure path */}
          <div className="rw-cert-box" data-testid="mcp-step1-admin-path">
            <div className="rw-row-between">
              <strong>Step 1 · Expose Forge MCP Tools on Your Jira Site in Atlassian Admin</strong>
              <span className="rw-badge rw-badge-neutral">Zero API Keys · OAuth 2.1</span>
            </div>
            <div className="rw-secondary">
              Open{' '}
              <strong>
                <code>admin.atlassian.com</code> → Apps → Sites → &lt;your-site&gt; → Connected
                apps → RightsWindow → Details → Tools → Expose tools to MCP-compatible apps
              </strong>{' '}
              (<code>{appAri}</code>).
            </div>
          </div>

          {/* Step 2: 1-click user consent check */}
          <div className="rw-cert-box">
            <div className="rw-row-between">
              <div>
                <strong>Step 2 · Prime Per-User Jira OAuth Consent (asUser)</strong>
                <div className="rw-secondary">
                  Verifies caller-scoped Jira permissions so restricted issues stay masked.
                </div>
              </div>
              <button
                type="button"
                className="rw-btn rw-btn-primary rw-btn-xs"
                disabled={consentBusy}
                data-testid="btn-mcp-verify-consent"
                onClick={handlePrimeConsent}
              >
                {consentBusy ? 'Checking...' : 'Verify User Consent'}
              </button>
            </div>
            {consentStatus && (
              <div className="rw-badge rw-badge-cleared" data-testid="mcp-consent-verified">
                <IconShieldCheck size={13} />
                <span>
                  OAuth Consent Active · {consentStatus.currentUser.displayName} (
                  {consentStatus.checkedAtIso.slice(11, 19)} UTC)
                </span>
              </div>
            )}
          </div>

          {/* Step 3: Claude Code / Cursor / Codex configs */}
          <div className="rw-cert-box">
            <div className="rw-row-between">
              <strong>Step 3 · Connect Claude Code, Cursor, or Codex CLI</strong>
              <div className="rw-row-wrap">
                {(
                  [
                    ['claude', 'Claude Code'],
                    ['cursor', 'Cursor mcp.json'],
                    ['codex', 'Codex CLI'],
                  ] as const
                ).map(([tab, label]) => (
                  <button
                    key={tab}
                    type="button"
                    className={`rw-btn rw-btn-xs${clientTab === tab ? ' rw-btn-primary' : ''}`}
                    data-testid={`mcp-tab-${tab}`}
                    onClick={() => setClientTab(tab)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="rw-hash-pill" data-testid="mcp-endpoint-url">
              Endpoint: {mcpEndpointUrl}
            </div>

            <pre className="rw-code-block" data-testid="mcp-client-snippet">
              {getClientConfigSnippet(clientTab)}
            </pre>

            <div className="rw-row-between">
              <span className="rw-muted">
                Exposes 8 deterministic <code>rovo:mcp</code> tools with zero third-party egress.
              </span>
              <div className="rw-row-wrap">
                {copiedNotice && <span className="rw-badge rw-badge-cleared">{copiedNotice}</span>}
                <button
                  type="button"
                  className="rw-btn rw-btn-xs"
                  onClick={() => handleCopy(clientTab, getClientConfigSnippet(clientTab))}
                >
                  Copy Config
                </button>
              </div>
            </div>
          </div>

          {/* Live MCP Tool Payload Tester */}
          <div className="rw-panel">
            <div className="rw-panel-header">
              <div className="rw-panel-title-group">
                <span className="rw-kicker">Interactive Live MCP Tool Payload Tester</span>
                <h3 className="rw-panel-title">
                  Execute Any of the 8 Shared Rovo &amp; MCP Tools Directly
                </h3>
              </div>
              <button
                type="button"
                className="rw-btn rw-btn-emerald rw-btn-xs"
                disabled={testBusy}
                data-testid="btn-run-mcp-tool"
                onClick={handleRunLiveTool}
              >
                {testBusy ? 'Executing...' : 'Execute MCP Tool Live'}
              </button>
            </div>

            <div className="rw-panel-body rw-split-2col">
              <div className="rw-stack-sm">
                <label htmlFor="rw-mcp-tool-select" className="rw-label">
                  MCP Tool (<code>rovo:mcp</code>)
                </label>
                <select
                  id="rw-mcp-tool-select"
                  className="rw-select"
                  data-testid="mcp-tool-select"
                  value={selectedTool}
                  onChange={(e) => handleSelectTool(e.target.value as McpToolKey)}
                >
                  {MCP_TOOL_KEYS.map((key) => (
                    <option key={key} value={key}>
                      {key}
                    </option>
                  ))}
                </select>

                <label htmlFor="rw-mcp-json-input" className="rw-label">
                  JSON Input Arguments
                </label>
                <textarea
                  id="rw-mcp-json-input"
                  className="rw-textarea rw-mono"
                  value={payloadText}
                  onChange={(e) => setPayloadText(e.target.value)}
                />
              </div>

              <div className="rw-stack-sm">
                <div className="rw-row-between">
                  <span className="rw-label">Deterministic Tool Output</span>
                  {testResult && (
                    <span className="rw-badge rw-badge-cleared" data-testid="mcp-latency-badge">
                      {testResult.toolKey} · {testResult.durationMs}ms
                    </span>
                  )}
                </div>

                {testError && (
                  <div className="rw-witness-box" role="alert">
                    {testError}
                  </div>
                )}

                <pre className="rw-code-block" data-testid="mcp-tool-output">
                  {testResult
                    ? JSON.stringify(testResult.output, null, 2)
                    : 'Click "Execute MCP Tool Live" to verify exact JSON payload returned over rovo:mcp.'}
                </pre>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
