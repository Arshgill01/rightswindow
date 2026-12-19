import React from 'react';
import type {
  AuditEventRecord,
  CampaignClearanceSummary,
  CampaignSnapshot,
  DriftAlertSummary,
  Id,
  RevocationSimulationResult,
  StagedRemediationDraft,
} from '../../../../src/domain/rightswindow/types';
import {
  formatAssetKindLabel,
  formatReleaseStatusLabel,
  formatShortDate,
  formatUsd,
  formatUsdExact,
} from '../utils/formatters';
import { IconShieldCheck } from './Icons';

export interface LedgerAssetsPanelProps {
  snapshot: CampaignSnapshot;
  clearanceSummary: CampaignClearanceSummary;
  events: AuditEventRecord[];
  stagedDrafts: StagedRemediationDraft[];
  driftAlerts: DriftAlertSummary[];
  revocationResult: RevocationSimulationResult | null;
  chainValid: boolean;
  busy: boolean;
  isReplayMode: boolean;
  onSimulateRevocation: (assetId: Id) => void;
  onResolveDraft: (draftId: Id, action: 'APPLY' | 'DISMISS') => void;
  onSelectReplaySequence: (seq: number) => void;
}

export function LedgerAssetsPanel({
  snapshot,
  clearanceSummary,
  events,
  stagedDrafts,
  driftAlerts,
  revocationResult,
  chainValid,
  busy,
  isReplayMode,
  onSimulateRevocation,
  onResolveDraft,
  onSelectReplaySequence,
}: LedgerAssetsPanelProps) {
  return (
    <div className="rw-stack-md" data-testid="ledger-assets-panel">
      {/* Staged Remediation Drafts (Human-in-the-Loop Sign-Off Queue) */}
      <section className="rw-panel" aria-labelledby="rw-drafts-heading">
        <div className="rw-panel-header">
          <div className="rw-panel-title-group">
            <span className="rw-kicker">Human-in-the-Loop Governance</span>
            <h2 id="rw-drafts-heading" className="rw-panel-title">
              Staged Rovo &amp; External MCP Remediation Drafts ({stagedDrafts.length})
            </h2>
          </div>
          <span className="rw-badge rw-badge-neutral">
            Zero silent mutations · Explicit human approval required
          </span>
        </div>
        <div className="rw-panel-body">
          {stagedDrafts.length === 0 ? (
            <div className="rw-muted">
              No pending remediation drafts. Run Rider Audit or invoke{' '}
              <code>stage-clearance-remediation</code> from Rovo / Claude Code MCP to stage a
              verified asset swap for sign-off.
            </div>
          ) : (
            <div className="rw-stack-sm">
              {stagedDrafts.map((draft) => (
                <div key={draft.draftId} className="rw-cert-box" data-testid={`staged-draft-${draft.draftId}`}>
                  <div className="rw-row-between">
                    <div className="rw-row-wrap">
                      <span className="rw-mono">
                        <strong>{draft.draftId}</strong>
                      </span>
                      <span className="rw-badge rw-badge-cleared">{draft.verificationMode}</span>
                      <span className="rw-badge rw-badge-neutral">{draft.status}</span>
                    </div>
                    <span className="rw-tabular">
                      Cost: <strong>{formatUsdExact(draft.totalSwapCostUsd)}</strong> · Protects:{' '}
                      <strong>{formatUsd(draft.mediaProtectedUsd)}</strong>
                    </span>
                  </div>
                  <div>{draft.rationale}</div>
                  {draft.status === 'PENDING' && !isReplayMode && (
                    <div className="rw-row-wrap">
                      <button
                        type="button"
                        className="rw-btn rw-btn-emerald rw-btn-xs"
                        disabled={busy}
                        onClick={() => onResolveDraft(draft.draftId, 'APPLY')}
                      >
                        Approve &amp; Apply Draft
                      </button>
                      <button
                        type="button"
                        className="rw-btn rw-btn-xs"
                        disabled={busy}
                        onClick={() => onResolveDraft(draft.draftId, 'DISMISS')}
                      >
                        Dismiss Draft
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Active Jira Drift Alarms */}
      {driftAlerts.length > 0 && (
        <section className="rw-panel" aria-labelledby="rw-drift-heading">
          <div className="rw-panel-header">
            <div className="rw-panel-title-group">
              <span className="rw-kicker">Real-Time Jira Issue Trigger</span>
              <h2 id="rw-drift-heading" className="rw-panel-title">
                Active Jira Due-Date &amp; Status Drift Alarms ({driftAlerts.length})
              </h2>
            </div>
          </div>
          <div className="rw-panel-body rw-stack-sm">
            {driftAlerts.map((alert) => (
              <div key={`${alert.eventSequence}-${alert.issueKey}`} className="rw-witness-box">
                <strong>
                  {alert.issueKey} · {alert.driftKind}
                </strong>
                <div>{alert.summary}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Atomic Licensed Asset Inventory & Pre-Cleared Backup Pool */}
      <section className="rw-panel" aria-labelledby="rw-assets-heading">
        <div className="rw-panel-header">
          <div className="rw-panel-title-group">
            <span className="rw-kicker">4D Licensed Rights Inventory</span>
            <h2 id="rw-assets-heading" className="rw-panel-title">
              Atomic Rights Assets &amp; Pre-Cleared Backup Pool ({snapshot.assets.length})
            </h2>
          </div>
        </div>

        {revocationResult && (
          <div className="rw-tripwire-banner" role="status">
            <div>
              <strong>Blast-Radius Simulation ({revocationResult.assetCode}):</strong>{' '}
              {revocationResult.summary}
            </div>
          </div>
        )}

        <div className="rw-panel-body">
          <div className="rw-table-wrap">
            <table className="rw-table">
              <thead>
                <tr>
                  <th>Asset Code</th>
                  <th>Name &amp; Licensor</th>
                  <th>Kind</th>
                  <th>Release Status</th>
                  <th>4D Grants &amp; Exclusions</th>
                  <th>Swap Cost / Exposure</th>
                  <th>Counterfactual</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.assets.map((asset) => {
                  const usage = clearanceSummary.assetUsageIndex[asset.id];
                  return (
                    <tr key={asset.id}>
                      <td className="rw-mono">
                        <strong>{asset.code}</strong>
                        {asset.isBackupPoolAsset && (
                          <div>
                            <span className="rw-badge rw-badge-cleared">Backup Pool</span>
                          </div>
                        )}
                      </td>
                      <td>
                        <strong>{asset.name}</strong>
                        <div className="rw-muted">{asset.licensor}</div>
                      </td>
                      <td>{formatAssetKindLabel(asset.kind)}</td>
                      <td>
                        <span
                          className={`rw-badge ${
                            asset.releaseStatus === 'SIGNED_VERIFIED'
                              ? 'rw-badge-cleared'
                              : 'rw-badge-blocked'
                          }`}
                        >
                          {formatReleaseStatusLabel(asset.releaseStatus)}
                        </span>
                      </td>
                      <td>
                        {asset.grants.map((g) => (
                          <div key={g.id}>
                            <strong>{g.territories.join('/')}</strong>
                            {g.excludedTerritories && g.excludedTerritories.length > 0
                              ? ` (excl. ${g.excludedTerritories.join('/')})`
                              : ''}{' '}
                            · {g.channels.join(', ')} · til{' '}
                            <strong>{formatShortDate(g.validUntilIso, true)}</strong>
                          </div>
                        ))}
                        {asset.exclusivityRestrictions.map((ex) => (
                          <div key={ex.id} className="rw-secondary">
                            Exclusivity: {ex.category} ({ex.competitorName})
                          </div>
                        ))}
                      </td>
                      <td className="rw-tabular">
                        {asset.isBackupPoolAsset
                          ? `${formatUsdExact(asset.replacementCostUsd)} swap`
                          : `${formatUsd(usage?.totalMediaUsd ?? 0)} across ${usage?.launchIds.length ?? 0} launches`}
                      </td>
                      <td>
                        {!asset.isBackupPoolAsset && (
                          <button
                            type="button"
                            className="rw-btn rw-btn-xs"
                            disabled={busy}
                            onClick={() => onSimulateRevocation(asset.id)}
                          >
                            Test Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Tamper-Evident SHA-256 Audit Ledger */}
      <section className="rw-panel" aria-labelledby="rw-ledger-heading">
        <div className="rw-panel-header">
          <div className="rw-panel-title-group">
            <span className="rw-kicker">Append-Only Forensic Hash Chain</span>
            <h2 id="rw-ledger-heading" className="rw-panel-title">
              Tamper-Evident SHA-256 Clearance Ledger ({events.length} Events)
            </h2>
          </div>
          <span className={`rw-badge ${chainValid ? 'rw-badge-cleared' : 'rw-badge-blocked'}`}>
            <IconShieldCheck size={13} />
            <span>{chainValid ? 'SHA-256 Chain Verified' : 'Chain Integrity Alert'}</span>
          </span>
        </div>

        <div className="rw-panel-body">
          <div className="rw-table-wrap">
            <table className="rw-table">
              <thead>
                <tr>
                  <th>Seq</th>
                  <th>Action</th>
                  <th>Summary</th>
                  <th>Previous → Event SHA-256</th>
                  <th>Time-Travel</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.sequence}>
                    <td className="rw-mono">#{ev.sequence}</td>
                    <td>
                      <span className="rw-badge rw-badge-neutral">{ev.actionType}</span>
                    </td>
                    <td>{ev.summary}</td>
                    <td className="rw-mono">
                      {ev.previousHash.slice(0, 10)}... → {ev.eventHash.slice(0, 12)}...
                    </td>
                    <td>
                      <button
                        type="button"
                        className="rw-btn rw-btn-xs"
                        onClick={() => onSelectReplaySequence(ev.sequence)}
                      >
                        Replay #{ev.sequence}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
