import React, { useEffect, useState } from 'react';
import type {
  CampaignSnapshot,
  Id,
  RightsRiderAmendment,
  RightsRiderAuditResult,
} from '../../../../src/domain/rightswindow/types';
import {
  formatClearanceShort,
  formatRiderAmendmentKind,
  formatUsd,
  formatUsdExact,
} from '../utils/formatters';
import {
  buildDefaultRiderAmendments,
  DEFAULT_AGENCY_RIDER_EMAIL,
} from '../utils/riderDefaults';
import { IconShieldCheck, IconSwap } from './Icons';

export interface RiderAuditPanelProps {
  snapshot: CampaignSnapshot;
  selectedLaunchId: Id;
  auditResult: RightsRiderAuditResult | null;
  busy: boolean;
  onRunAudit: (riderText: string, amendments: RightsRiderAmendment[], launchId: Id) => void;
  onStageRemediationDraft: (audit: RightsRiderAuditResult) => void;
  onApplyRecommendedSwap?: (audit: RightsRiderAuditResult) => void;
}

export function RiderAuditPanel({
  snapshot,
  selectedLaunchId,
  auditResult,
  busy,
  onRunAudit,
  onStageRemediationDraft,
  onApplyRecommendedSwap,
}: RiderAuditPanelProps) {
  const selectedLaunch =
    snapshot.launches.find((l) => l.id === selectedLaunchId) ?? snapshot.launches[0];

  const [riderText, setRiderText] = useState<string>(
    selectedLaunch?.seededAgencyRiderText || DEFAULT_AGENCY_RIDER_EMAIL,
  );
  const [amendments, setAmendments] = useState<RightsRiderAmendment[]>(() =>
    buildDefaultRiderAmendments(snapshot),
  );

  useEffect(() => {
    setRiderText(selectedLaunch?.seededAgencyRiderText || DEFAULT_AGENCY_RIDER_EMAIL);
    setAmendments(buildDefaultRiderAmendments(snapshot));
  }, [snapshot.campaignId]);

  return (
    <div className="rw-stack-md" data-testid="rider-audit-panel">
      <section className="rw-panel" aria-labelledby="rw-rider-heading">
        <div className="rw-panel-header">
          <div className="rw-panel-title-group">
            <span className="rw-kicker">Solver 4 · Agency Contract Amendment Red-Team</span>
            <h2 id="rw-rider-heading" className="rw-panel-title">
              Unstructured Agency Rider Intake &amp; Deterministic 4D Breakage Audit
            </h2>
          </div>
          <div className="rw-row-wrap">
            <button
              type="button"
              className="rw-btn rw-btn-xs"
              onClick={() => {
                setRiderText(selectedLaunch?.seededAgencyRiderText || DEFAULT_AGENCY_RIDER_EMAIL);
                setAmendments(buildDefaultRiderAmendments(snapshot));
              }}
            >
              Load Hero 3-Clause EMEA Rider
            </button>
            <button
              type="button"
              className="rw-btn rw-btn-primary"
              disabled={busy}
              data-testid="btn-run-rider-audit"
              onClick={() => onRunAudit(riderText, amendments, selectedLaunch.id)}
            >
              {busy ? 'Auditing Clauses...' : 'Audit Rider & Compute Blast Radius'}
            </button>
          </div>
        </div>

        <div className="rw-panel-body rw-stack-md">
          <div className="rw-field">
            <label htmlFor="rw-rider-email-input" className="rw-label">
              Incoming Agency / Licensor Amendment Email (3-Paragraph Rider Prose)
            </label>
            <textarea
              id="rw-rider-email-input"
              className="rw-textarea"
              value={riderText}
              onChange={(e) => setRiderText(e.target.value)}
            />
          </div>

          <div className="rw-stack-sm">
            <div className="rw-row-between">
              <span className="rw-label">
                Extracted 4D Amendment Deltas ({amendments.length} Structured Clauses)
              </span>
              <span className="rw-muted">
                Extracted identically by RightsWindow Campaign Advisor or Claude Code MCP
              </span>
            </div>

            <div className="rw-table-wrap">
              <table className="rw-table">
                <thead>
                  <tr>
                    <th>Clause</th>
                    <th>Amendment Type</th>
                    <th>Target Asset</th>
                    <th>4D Scope</th>
                    <th>Plain-English Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {amendments.map((am, idx) => (
                    <tr key={am.id}>
                      <td className="rw-mono">#{idx + 1}</td>
                      <td>
                        <span className="rw-badge rw-badge-neutral">
                          {formatRiderAmendmentKind(am.kind)}
                        </span>
                      </td>
                      <td className="rw-mono">{am.assetId ?? 'N/A'}</td>
                      <td>
                        {(am.territories ?? ['ALL']).join(', ')} ×{' '}
                        {(am.channels ?? ['ALL']).join(', ')}
                        {am.newValidUntilIso ? ` → ${am.newValidUntilIso}` : ''}
                      </td>
                      <td>{am.clauseText}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      {auditResult && (
        <section className="rw-panel" aria-labelledby="rw-rider-results-heading" data-testid="rider-audit-results">
          <div className="rw-panel-header">
            <div className="rw-panel-title-group">
              <span className="rw-kicker">Deterministic Before-vs-After Impact Report</span>
              <h3 id="rw-rider-results-heading" className="rw-panel-title">
                {auditResult.summary}
              </h3>
            </div>
            <div className="rw-row-wrap">
              <button
                type="button"
                className="rw-btn"
                disabled={busy}
                data-testid="btn-stage-rider-draft"
                onClick={() => onStageRemediationDraft(auditResult)}
              >
                <IconShieldCheck size={14} />
                <span>Stage Remediation Draft for Sign-Off</span>
              </button>
              {onApplyRecommendedSwap &&
                auditResult.recommendedSwapPlan &&
                auditResult.recommendedSwapPlan.bestSwapPlan.swaps.length > 0 && (
                  <button
                    type="button"
                    className="rw-btn rw-btn-emerald"
                    disabled={busy}
                    onClick={() => onApplyRecommendedSwap(auditResult)}
                  >
                    <IconSwap size={14} />
                    <span>
                      Apply{' '}
                      {formatUsdExact(
                        auditResult.recommendedSwapPlan.bestSwapPlan.totalSwapCostUsd,
                      )}{' '}
                      Swap Now
                    </span>
                  </button>
                )}
            </div>
          </div>

          <div className="rw-panel-body rw-stack-md">
            <div className="rw-kpi-grid">
              <div className="rw-kpi-tile">
                <span className="rw-kicker">Valid Clauses</span>
                <span className="rw-kpi-value">{auditResult.validClauseCount}</span>
                <span className="rw-muted">
                  {auditResult.unparsedOrInvalidClauseCount} rejected fail-closed
                </span>
              </div>
              <div className="rw-kpi-tile">
                <span className="rw-kicker">Newly Broken Launches</span>
                <span className="rw-kpi-value">{auditResult.newlyBlockedLaunchIds.length}</span>
                <span className="rw-muted">
                  {auditResult.newlyBlockedLaunchIds.join(', ') || 'None'}
                </span>
              </div>
              <div className="rw-kpi-tile">
                <span className="rw-kicker">Incremental Media Exposed</span>
                <span className="rw-kpi-value">
                  +{formatUsd(Math.max(0, auditResult.deltaMediaAtRiskUsd))}
                </span>
                <span className="rw-muted">
                  Total at risk: {formatUsd(auditResult.afterMediaAtRiskUsd)}
                </span>
              </div>
              <div className="rw-kpi-tile">
                <span className="rw-kicker">Optimal Fix Cost</span>
                <span className="rw-kpi-value">
                  {auditResult.recommendedSwapPlan
                    ? formatUsdExact(
                        auditResult.recommendedSwapPlan.bestSwapPlan.totalSwapCostUsd,
                      )
                    : 'N/A'}
                </span>
                <span className="rw-muted">
                  {auditResult.recommendedSwapPlan?.bestSwapPlan.swaps
                    .map((s) => `${s.fromAssetCode} → ${s.toAssetCode}`)
                    .join(', ') || 'Verified'}
                </span>
              </div>
            </div>

            <div className="rw-table-wrap">
              <table className="rw-table">
                <thead>
                  <tr>
                    <th>Clause</th>
                    <th>Newly Blocked Launches</th>
                    <th>Media Spend Exposed</th>
                    <th>Clause Attribution</th>
                  </tr>
                </thead>
                <tbody>
                  {auditResult.clauseFindings.map((f) => (
                    <tr key={f.amendmentId}>
                      <td className="rw-mono">{f.amendmentId}</td>
                      <td>
                        {f.newlyBlockedLaunchIds.length > 0 ? (
                          <span className="rw-badge rw-badge-blocked">
                            {f.newlyBlockedLaunchIds.join(', ')}
                          </span>
                        ) : (
                          <span className="rw-badge rw-badge-cleared">0 new blocks</span>
                        )}
                      </td>
                      <td className="rw-tabular">{formatUsdExact(f.exposedMediaUsd)}</td>
                      <td>{f.validationError ?? f.clauseText}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rw-table-wrap">
              <table className="rw-table">
                <thead>
                  <tr>
                    <th>Launch</th>
                    <th>Before Rider</th>
                    <th>After Rider</th>
                    <th>Media Budget</th>
                    <th>Primary Witness Path</th>
                  </tr>
                </thead>
                <tbody>
                  {auditResult.launchDeltas.map((d) => (
                    <tr key={d.launchId}>
                      <td className="rw-mono">{d.jiraIssueKey || d.launchCode}</td>
                      <td>{formatClearanceShort(d.beforeState)}</td>
                      <td>
                        <span
                          className={`rw-badge ${
                            d.isClearedAfter ? 'rw-badge-cleared' : 'rw-badge-blocked'
                          }`}
                        >
                          {formatClearanceShort(d.afterState)}
                        </span>
                      </td>
                      <td className="rw-tabular">{formatUsdExact(d.mediaBudgetUsd)}</td>
                      <td className="rw-mono">{d.primaryWitnessPath}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
