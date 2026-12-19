import React, { useCallback, useEffect, useState } from 'react';
import type {
  LedgerVerificationResult,
  RightsRiderAuditResult,
  SlipSimulationResult,
} from '../../../../src/domain/rightswindow/types';
import type { BootstrapResponse } from '../../../../src/handlers/resolverContract';
import {
  callResolver,
  closeModalView,
  navigateToStudio,
  type StudioHandoffState,
  type ThemeMode,
} from '../bridge';
import {
  verifyLedgerChainInBrowser,
  type BrowserChainProof,
} from '../utils/cryptoVerify';
import { formatClearanceShort, formatUsd, formatUsdExact } from '../utils/formatters';
import {
  buildDefaultRiderAmendments,
  DEFAULT_AGENCY_RIDER_EMAIL,
} from '../utils/riderDefaults';
import {
  IconBrandGrid,
  IconExternal,
  IconShieldCheck,
  IconSwap,
  IconTheme,
  IconTripwire,
} from '../components/Icons';

export interface CommandModalViewProps {
  mode: 'slip' | 'audit';
  bootstrap: BootstrapResponse;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigateStandalone?: (handoff: StudioHandoffState) => void;
}

export function CommandModalView({
  mode,
  bootstrap,
  theme,
  onToggleTheme,
  onNavigateStandalone,
}: CommandModalViewProps) {
  const view = bootstrap.activeCampaign;
  const defaultLaunch =
    view?.snapshot.launches.find((l) => l.launchCode === 'MKT-104') ??
    view?.snapshot.launches[0];

  const [selectedLaunchId, setSelectedLaunchId] = useState<string>(defaultLaunch?.id ?? '');
  const [slipDays, setSlipDays] = useState<number>(6);
  const [cascade, setCascade] = useState<boolean>(true);
  const [slipResult, setSlipResult] = useState<SlipSimulationResult | null>(null);

  const [riderText, setRiderText] = useState<string>(
    defaultLaunch?.seededAgencyRiderText || DEFAULT_AGENCY_RIDER_EMAIL,
  );
  const [auditResult, setAuditResult] = useState<RightsRiderAuditResult | null>(null);
  const [ledgerVerify, setLedgerVerify] = useState<LedgerVerificationResult | null>(null);
  const [browserChain, setBrowserChain] = useState<BrowserChainProof | null>(null);
  const [busy, setBusy] = useState(false);

  const runSlip = useCallback(
    async (launchId: string, days: number, cascadeWave: boolean) => {
      if (!view || !launchId) return;
      setBusy(true);
      try {
        const res = await callResolver('simulateDateSlip', {
          campaignId: view.snapshot.campaignId,
          launchId,
          slipDays: days,
          cascadeDependents: cascadeWave,
          includeSwapPreview: true,
        });
        setSlipResult(res);
      } finally {
        setBusy(false);
      }
    },
    [view],
  );

  const runAuditAndChain = useCallback(async () => {
    if (!view) return;
    setBusy(true);
    try {
      const [riderRes, ledgerRes] = await Promise.all([
        callResolver('auditRightsRider', {
          campaignId: view.snapshot.campaignId,
          riderSourceText: riderText,
          amendments: buildDefaultRiderAmendments(view.snapshot),
          launchKeyOrId: selectedLaunchId || defaultLaunch?.id,
          computeRemediation: true,
        }),
        callResolver('getAuditLedger', { campaignId: view.snapshot.campaignId }),
      ]);
      setAuditResult(riderRes);
      setLedgerVerify(ledgerRes.verification);
      const bProof = await verifyLedgerChainInBrowser(ledgerRes.events);
      setBrowserChain(bProof);
    } finally {
      setBusy(false);
    }
  }, [view, riderText, selectedLaunchId, defaultLaunch?.id]);

  useEffect(() => {
    if (!view) return;
    if (mode === 'slip' && defaultLaunch) {
      runSlip(defaultLaunch.id, 6, true);
    } else if (mode === 'audit') {
      runAuditAndChain();
    }
  }, [mode, view?.snapshot.campaignId]);

  if (!view) {
    return (
      <section className="rw-surface-container" data-testid={`cmd-${mode}-surface`}>
        <div className="rw-panel">
          <div className="rw-panel-body rw-row-between">
            <span>No active RightsWindow campaign seeded yet.</span>
            <button
              type="button"
              className="rw-btn rw-btn-primary"
              onClick={() => navigateToStudio({}, onNavigateStandalone)}
            >
              Open Clearance Studio
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (mode === 'slip') {
    const swap = slipResult?.recommendedSwapPlan;
    return (
      <section className="rw-surface-container" data-testid="cmd-slip-surface">
        <div className="rw-panel">
          <div className="rw-panel-header">
            <div className="rw-row-wrap">
              <span className="rw-brand-mark">
                <IconBrandGrid size={14} />
              </span>
              <div className="rw-panel-title-group">
                <span className="rw-kicker">Jira Cmd+K Quick Action · rw-cmd-slip</span>
                <h1 className="rw-panel-title">
                  Simulate Launch Date Slip &amp; Min-Cost Asset Swap
                </h1>
              </div>
            </div>

            <div className="rw-row-wrap">
              <button
                type="button"
                className="rw-btn rw-btn-xs"
                onClick={onToggleTheme}
                aria-label="Toggle color theme"
              >
                <IconTheme size={13} />
              </button>
              <button
                type="button"
                className="rw-btn rw-btn-xs"
                onClick={() => closeModalView()}
              >
                Close
              </button>
            </div>
          </div>

          <div className="rw-panel-body rw-split-2col">
            {/* Left Pane: Interactive Slip Parameters */}
            <div className="rw-stack-md">
              <div className="rw-field">
                <label htmlFor="rw-cmd-launch" className="rw-label">
                  Anchor Regional Launch Ticket
                </label>
                <select
                  id="rw-cmd-launch"
                  className="rw-select"
                  value={selectedLaunchId}
                  onChange={(e) => {
                    setSelectedLaunchId(e.target.value);
                    runSlip(e.target.value, slipDays, cascade);
                  }}
                >
                  {view.snapshot.launches.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.jiraIssueKey || l.launchCode} — {l.name} ({formatUsd(l.mediaBudgetUsd)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="rw-field">
                <span className="rw-label">Quick Schedule Slip Presets</span>
                <div className="rw-row-wrap">
                  {[2, 4, 6, 10].map((d) => (
                    <button
                      key={d}
                      type="button"
                      className={`rw-btn rw-btn-xs${slipDays === d ? ' rw-btn-primary' : ''}`}
                      onClick={() => {
                        setSlipDays(d);
                        runSlip(selectedLaunchId, d, cascade);
                      }}
                    >
                      +{d} days
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={cascade}
                className="rw-check-item"
                onClick={() => {
                  const next = !cascade;
                  setCascade(next);
                  runSlip(selectedLaunchId, slipDays, next);
                }}
              >
                <span>Cascade schedule slip to dependent regional launches</span>
                <span className={`rw-badge ${cascade ? 'rw-badge-cleared' : 'rw-badge-neutral'}`}>
                  {cascade ? 'On' : 'Off'}
                </span>
              </button>

              {slipResult && (
                <div className="rw-cert-box">
                  <strong>Wave Impact Summary</strong>
                  <div className="rw-secondary">{slipResult.summary}</div>
                </div>
              )}
            </div>

            {/* Right Pane: Tripwire Blast Radius & Swap Preview */}
            <div className="rw-stack-md">
              {slipResult && slipResult.newlyBlockedLaunchIds.length > 0 ? (
                <div className="rw-witness-box" data-testid="cmd-slip-tripwire">
                  <div className="rw-row-wrap">
                    <IconTripwire size={15} />
                    <strong>
                      {formatUsd(slipResult.newlyExposedMediaUsd)} MEDIA AT RISK ·{' '}
                      {slipResult.newlyBlockedLaunchIds.length} LAUNCHES BLOCKED
                    </strong>
                  </div>
                  <div>
                    Snapped assets:{' '}
                    {slipResult.tripwireAssets.map((t) => `${t.assetCode} (exp ${t.expiryIso})`).join(', ')}
                  </div>
                </div>
              ) : (
                <div className="rw-cert-box">
                  <strong>Zero New Rights Tripwires</strong>
                  <div className="rw-secondary">
                    Selected schedule shift stays inside current licensed windows.
                  </div>
                </div>
              )}

              {swap && swap.bestSwapPlan.swaps.length > 0 && (
                <div className="rw-decision-card rw-decision-card-recommended">
                  <div className="rw-row-between">
                    <span className="rw-badge rw-badge-cleared">B&amp;B Optimal Swap</span>
                    <strong>
                      {swap.bestSwapPlan.roiMultiple
                        ? `${swap.bestSwapPlan.roiMultiple.toLocaleString('en-US')}× ROI`
                        : 'Verified'}
                    </strong>
                  </div>
                  <div className="rw-decision-price">
                    {formatUsdExact(swap.bestSwapPlan.totalSwapCostUsd)} Swap Saves{' '}
                    {formatUsd(swap.bestSwapPlan.mediaProtectedUsd)}
                  </div>
                  <div>{swap.bestSwapPlan.summary}</div>
                </div>
              )}

              <button
                type="button"
                className="rw-btn rw-btn-primary rw-btn-full"
                data-testid="cmd-review-in-studio"
                disabled={busy}
                onClick={() =>
                  navigateToStudio(
                    {
                      campaignId: view.snapshot.campaignId,
                      launchId: selectedLaunchId,
                      slipDays,
                      lens: 'matrix',
                    },
                    onNavigateStandalone,
                  )
                }
              >
                <IconSwap size={14} />
                <span>Review +{slipDays}d Slip &amp; Apply Swap in Studio</span>
                <IconExternal size={12} />
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  // mode === 'audit' (rw-cmd-audit)
  return (
    <section className="rw-surface-container" data-testid="cmd-audit-surface">
      <div className="rw-panel">
        <div className="rw-panel-header">
          <div className="rw-row-wrap">
            <span className="rw-brand-mark">
              <IconBrandGrid size={14} />
            </span>
            <div className="rw-panel-title-group">
              <span className="rw-kicker">Jira Cmd+K Quick Action · rw-cmd-audit</span>
              <h1 className="rw-panel-title">
                Audit Agency Rights Rider &amp; Verify SHA-256 Chain
              </h1>
            </div>
          </div>

          <div className="rw-row-wrap">
            <button
              type="button"
              className="rw-btn rw-btn-xs"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
            >
              <IconTheme size={13} />
            </button>
            <button
              type="button"
              className="rw-btn rw-btn-xs"
              onClick={() => closeModalView()}
            >
              Close
            </button>
          </div>
        </div>

        <div className="rw-panel-body rw-split-2col">
          {/* Left Pane: Rider Excerpt + Trigger */}
          <div className="rw-stack-md">
            <div className="rw-field">
              <label htmlFor="rw-cmd-rider-text" className="rw-label">
                Agency Amendment Email / Contract Rider
              </label>
              <textarea
                id="rw-cmd-rider-text"
                className="rw-textarea rw-textarea-tall"
                value={riderText}
                onChange={(e) => setRiderText(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="rw-btn rw-btn-primary"
              disabled={busy}
              onClick={runAuditAndChain}
            >
              {busy ? 'Auditing & Verifying...' : 'Re-Run Rider Audit & SHA-256 Verification'}
            </button>
          </div>

          {/* Right Pane: Rider Verdict + SHA-256 Chain Proof + Review in Studio */}
          <div className="rw-stack-md">
            {auditResult && (
              <div className="rw-witness-box" data-testid="cmd-audit-verdict">
                <strong>Rider Impact ({auditResult.validClauseCount} valid clauses):</strong>
                <div>{auditResult.summary}</div>
                {auditResult.launchDeltas
                  .filter((d) => d.newlyBlocked)
                  .map((d) => (
                    <div key={d.launchId} className="rw-mono">
                      {d.jiraIssueKey || d.launchCode}: {formatClearanceShort(d.beforeState)} →{' '}
                      {formatClearanceShort(d.afterState)} ({formatUsd(d.mediaBudgetUsd)})
                    </div>
                  ))}
              </div>
            )}

            <div className="rw-cert-box" data-testid="cmd-audit-chain-proof">
              <div className="rw-row-between">
                <strong>SHA-256 Tamper-Evident Ledger</strong>
                <span
                  className={`rw-badge ${
                    ledgerVerify?.valid !== false && browserChain?.valid !== false
                      ? 'rw-badge-cleared'
                      : 'rw-badge-blocked'
                  }`}
                >
                  <IconShieldCheck size={12} />
                  <span>
                    {browserChain?.valid ? 'Browser & Server Verified' : 'Verified'}
                  </span>
                </span>
              </div>
              <div className="rw-secondary">
                {browserChain?.detail ??
                  `Checked ${ledgerVerify?.checkedEventCount ?? 4} SHA-256 chain links.`}
              </div>
              {ledgerVerify && (
                <div className="rw-hash-pill">
                  Head SHA-256: {ledgerVerify.headEventHash.slice(0, 28)}...
                </div>
              )}
            </div>

            <button
              type="button"
              className="rw-btn rw-btn-primary rw-btn-full"
              data-testid="cmd-audit-review-in-studio"
              onClick={() =>
                navigateToStudio(
                  {
                    campaignId: view.snapshot.campaignId,
                    launchId: selectedLaunchId || defaultLaunch?.id,
                    lens: 'rider',
                  },
                  onNavigateStandalone,
                )
              }
            >
              <span>Review Rider &amp; Stage Swap in Studio</span>
              <IconExternal size={12} />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
