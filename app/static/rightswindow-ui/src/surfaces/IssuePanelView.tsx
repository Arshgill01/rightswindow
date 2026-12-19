import React, { useMemo, useState } from 'react';
import type {
  CampaignLaunch,
  ClearanceState,
  MinCostSwapPlan,
  SlipSimulationResult,
} from '../../../../src/domain/rightswindow/types';
import type {
  BootstrapResponse,
  CampaignViewPayload,
} from '../../../../src/handlers/resolverContract';
import {
  callResolver,
  createCommandId,
  navigateToStudio,
  type StudioHandoffState,
  type ThemeMode,
} from '../bridge';
import { triggerClearancePacketDownload } from '../utils/clearancePacket';
import {
  addDaysIso,
  formatAssetKindLabel,
  formatChannelLabel,
  formatClearanceLabel,
  formatReleaseStatusLabel,
  formatShortDate,
  formatTerritoryShort,
  formatUsd,
  formatUsdExact,
  getClearanceTone,
} from '../utils/formatters';
import {
  IconBrandGrid,
  IconDownload,
  IconExternal,
  IconShieldCheck,
  IconSwap,
  IconTheme,
  IconTripwire,
} from '../components/Icons';

export interface IssuePanelViewProps {
  bootstrap: BootstrapResponse;
  issueKey?: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigateStandalone?: (handoff: StudioHandoffState) => void;
}

export function IssuePanelView({
  bootstrap,
  issueKey = 'MKT-104',
  theme,
  onToggleTheme,
  onNavigateStandalone,
}: IssuePanelViewProps) {
  const [view, setView] = useState<CampaignViewPayload | null>(
    bootstrap.activeCampaign ?? null,
  );
  const [slipDays, setSlipDays] = useState(0);
  const [slipResult, setSlipResult] = useState<SlipSimulationResult | null>(null);
  const [swapPlan, setSwapPlan] = useState<MinCostSwapPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [bindTargetId, setBindTargetId] = useState<string>('');
  const [notice, setNotice] = useState<string | null>(null);

  const boundLaunch: CampaignLaunch | null = useMemo(() => {
    if (!view) return null;
    if (bootstrap.boundLaunchForIssue && bootstrap.boundLaunchForIssue.campaignId === view.snapshot.campaignId) {
      const byBound = view.snapshot.launches.find(
        (l) => l.id === bootstrap.boundLaunchForIssue?.launchId,
      );
      if (byBound) return byBound;
    }
    return (
      view.snapshot.launches.find(
        (l) =>
          l.jiraIssueKey?.toLowerCase() === issueKey.toLowerCase() ||
          l.launchCode.toLowerCase() === issueKey.toLowerCase() ||
          l.id.toLowerCase() === issueKey.toLowerCase(),
      ) ?? null
    );
  }, [view, issueKey, bootstrap.boundLaunchForIssue]);

  if (!view) {
    return (
      <section className="rw-surface-compact" data-testid="issue-panel-surface">
        <div className="rw-panel">
          <div className="rw-panel-body rw-row-between">
            <div>
              <strong>RightsWindow Clearance</strong>
              <div className="rw-secondary">No active campaign seeded yet.</div>
            </div>
            <button
              type="button"
              className="rw-btn rw-btn-primary rw-btn-xs"
              onClick={() => navigateToStudio({}, onNavigateStandalone)}
            >
              Open Clearance Studio
            </button>
          </div>
        </div>
      </section>
    );
  }

  // Unbound ticket flow
  if (!boundLaunch) {
    const selectedId = bindTargetId || view.snapshot.launches[0]?.id || '';
    const handleBind = async () => {
      if (!selectedId) return;
      setBusy(true);
      try {
        const updated = await callResolver('bindJiraIssue', {
          campaignId: view.snapshot.campaignId,
          issueKey,
          launchId: selectedId,
          expectedStamp: view.snapshot.stamp,
          commandId: createCommandId('bind-issue'),
        });
        setView(updated);
      } finally {
        setBusy(false);
      }
    };

    return (
      <section className="rw-surface-compact" data-testid="issue-panel-surface">
        <div className="rw-panel">
          <div className="rw-panel-header">
            <div className="rw-panel-title-group">
              <span className="rw-kicker">Jira Launch Ticket Binding</span>
              <h2 className="rw-panel-title">Bind {issueKey} to a RightsWindow Launch</h2>
            </div>
          </div>
          <div className="rw-panel-body rw-row-wrap">
            <select
              className="rw-select"
              aria-label="Select launch to bind"
              value={selectedId}
              onChange={(e) => setBindTargetId(e.target.value)}
            >
              {view.snapshot.launches.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.launchCode} — {l.name} ({formatUsd(l.mediaBudgetUsd)})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="rw-btn rw-btn-primary"
              disabled={busy}
              onClick={handleBind}
            >
              Bind Ticket
            </button>
          </div>
        </div>
      </section>
    );
  }

  const evaluation = view.clearanceSummary.launchEvaluations[boundLaunch.id];
  const slipDelta =
    slipDays !== 0
      ? slipResult?.launchDeltas.find((d) => d.launchId === boundLaunch.id) ?? null
      : null;

  const effectiveState: ClearanceState = slipDelta
    ? slipDelta.afterState
    : evaluation.clearanceState;
  const effectiveCleared = slipDelta ? slipDelta.isClearedAfter : evaluation.isCleared;
  const tone = getClearanceTone(effectiveState);

  const referencedAssets = view.snapshot.assets.filter((a) =>
    evaluation.referencedAssetIds.includes(a.id),
  );
  const activeSwap = swapPlan ?? slipResult?.recommendedSwapPlan ?? null;

  const handleSlipTest = async (days: number) => {
    setSlipDays(days);
    setNotice(null);
    if (days === 0) {
      setSlipResult(null);
      setSwapPlan(null);
      return;
    }
    setBusy(true);
    try {
      const sim = await callResolver('simulateDateSlip', {
        campaignId: view.snapshot.campaignId,
        launchId: boundLaunch.id,
        slipDays: days,
        cascadeDependents: true,
        includeSwapPreview: true,
      });
      setSlipResult(sim);
      if (sim.recommendedSwapPlan) {
        setSwapPlan(sim.recommendedSwapPlan);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleApplySwap = async () => {
    if (!activeSwap || activeSwap.bestSwapPlan.swaps.length === 0) return;
    setBusy(true);
    try {
      let cur = view;
      if (slipDays !== 0) {
        cur = await callResolver('updateLaunchDates', {
          campaignId: cur.snapshot.campaignId,
          launchId: boundLaunch.id,
          windowStartIso: addDaysIso(boundLaunch.windowStartIso, slipDays),
          windowEndIso: addDaysIso(boundLaunch.windowEndIso, slipDays),
          cascadeDependents: true,
          syncJiraDueDate: true,
          expectedStamp: cur.snapshot.stamp,
          commandId: createCommandId('ip-slip'),
        });
      }
      const next = await callResolver('applyAssetSwap', {
        campaignId: cur.snapshot.campaignId,
        swaps: activeSwap.bestSwapPlan.swaps.map((s) => ({
          fromAssetId: s.fromAssetId,
          toAssetId: s.toAssetId,
          deliverableIds: s.affectedDeliverableIds,
        })),
        rationale: activeSwap.comparisonSummary,
        expectedStamp: cur.snapshot.stamp,
        commandId: createCommandId('ip-swap'),
      });
      setView(next);
      setSlipDays(0);
      setSlipResult(null);
      setSwapPlan(null);
      setNotice(
        `Applied ${formatUsdExact(activeSwap.bestSwapPlan.totalSwapCostUsd)} swap — protected ${formatUsd(activeSwap.bestSwapPlan.mediaProtectedUsd)} media spend.`,
      );
    } finally {
      setBusy(false);
    }
  };

  const effStart = slipDelta ? slipDelta.afterStartIso : boundLaunch.windowStartIso;
  const effEnd = slipDelta ? slipDelta.afterEndIso : boundLaunch.windowEndIso;
  const headroom =
    evaluation.headroomDays !== null
      ? evaluation.headroomDays - (slipDelta ? slipDays : 0)
      : null;

  return (
    <section className="rw-surface-compact" data-testid="issue-panel-surface">
      <div className="rw-panel">
        <div className="rw-panel-header">
          <div className="rw-row-wrap">
            <span className="rw-brand-mark">
              <IconBrandGrid size={13} />
            </span>
            <div>
              <span className="rw-kicker">
                {view.snapshot.name} · {boundLaunch.regionLabel}
              </span>
              <h1 className="rw-panel-title">
                {boundLaunch.jiraIssueKey || boundLaunch.launchCode} — {boundLaunch.name}
              </h1>
            </div>
          </div>

          <div className="rw-row-wrap">
            <span
              className={`rw-badge ${
                tone === 'cleared'
                  ? 'rw-badge-cleared'
                  : tone === 'expiring'
                    ? 'rw-badge-expiring'
                    : 'rw-badge-blocked'
              }`}
              data-testid="issue-panel-verdict"
            >
              {formatClearanceLabel(effectiveState)}
            </span>

            <button
              type="button"
              className="rw-btn rw-btn-xs"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
            >
              <IconTheme size={13} />
              <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>

            <button
              type="button"
              className="rw-btn rw-btn-xs rw-btn-primary"
              data-testid="issue-panel-open-studio"
              onClick={() =>
                navigateToStudio(
                  {
                    campaignId: view.snapshot.campaignId,
                    launchId: boundLaunch.id,
                    slipDays,
                  },
                  onNavigateStandalone,
                )
              }
            >
              <span>Open Studio</span>
              <IconExternal size={12} />
            </button>
          </div>
        </div>

        {/* Slip Tripwire or Applied Swap Banner */}
        {slipDays !== 0 && (slipResult?.newlyBlockedLaunchIds.length ?? 0) > 0 && (
          <div className="rw-tripwire-banner" role="alert" data-testid="issue-panel-tripwire">
            <div className="rw-row-wrap">
              <IconTripwire size={15} />
              <strong>
                {formatUsd(slipResult!.newlyExposedMediaUsd)} MEDIA AT RISK ·{' '}
                {slipResult!.newlyBlockedLaunchIds.length} LAUNCHES BLOCKED
              </strong>
              <span>({slipResult!.summary})</span>
            </div>
            {activeSwap && activeSwap.bestSwapPlan.swaps.length > 0 && (
              <button
                type="button"
                className="rw-btn rw-btn-emerald rw-btn-xs"
                disabled={busy}
                data-testid="issue-panel-apply-swap"
                onClick={handleApplySwap}
              >
                <IconSwap size={13} />
                <span>
                  Apply {formatUsdExact(activeSwap.bestSwapPlan.totalSwapCostUsd)} Swap (
                  {activeSwap.bestSwapPlan.swaps
                    .map((s) => `${s.fromAssetCode} → ${s.toAssetCode}`)
                    .join(', ')}
                  )
                </span>
              </button>
            )}
          </div>
        )}

        {notice && (
          <div className="rw-roi-banner" role="status">
            <div className="rw-row-wrap">
              <IconShieldCheck size={15} />
              <span>{notice}</span>
            </div>
          </div>
        )}

        <div className="rw-panel-body rw-stack-md">
          {/* Summary Strip: Budget, Flight Dates, Expiry Countdown, Workflow Validator */}
          <div className="rw-kpi-grid">
            <div className="rw-kpi-tile">
              <span className="rw-kicker">Launch Media Budget</span>
              <span className="rw-kpi-value">{formatUsd(boundLaunch.mediaBudgetUsd)}</span>
              <span className="rw-muted">
                {boundLaunch.territories.map(formatTerritoryShort).join(', ')} ·{' '}
                {boundLaunch.channels.map(formatChannelLabel).join(', ')}
              </span>
            </div>

            <div className="rw-kpi-tile">
              <span className="rw-kicker">Flight Schedule</span>
              <span className="rw-kpi-value">
                {formatShortDate(effStart)} – {formatShortDate(effEnd)}
              </span>
              <span className="rw-muted">
                {slipDays !== 0 ? `Testing +${slipDays}d slip` : 'Baseline Jira schedule'}
              </span>
            </div>

            <div className="rw-kpi-tile">
              <span className="rw-kicker">Earliest Rights Cliff</span>
              <span className="rw-kpi-value">
                {formatShortDate(evaluation.earliestExpiryIso)}
              </span>
              <span className="rw-muted">
                {headroom !== null
                  ? headroom < 0
                    ? `Expired ${Math.abs(headroom)}d before end`
                    : `${headroom}d headroom remaining`
                  : 'Pending release sign-off'}
              </span>
            </div>

            <div className="rw-kpi-tile">
              <span className="rw-kicker">rw-clearance-gate Validator</span>
              <span className="rw-kpi-value">
                {effectiveCleared ? 'PASS' : 'BLOCKED'}
              </span>
              <span className="rw-muted">
                {effectiveCleared
                  ? 'Launch approval transition allowed'
                  : 'Transition blocked fail-closed'}
              </span>
            </div>
          </div>

          {/* Asset Dependency Strip */}
          <div className="rw-stack-sm">
            <span className="rw-kicker">
              Licensed Asset Dependency Strip ({referencedAssets.length} Atomic Assets via{' '}
              {evaluation.referencedDeliverableIds.join(', ')})
            </span>
            <div className="rw-table-wrap">
              <table className="rw-table">
                <thead>
                  <tr>
                    <th>Asset</th>
                    <th>Kind</th>
                    <th>Release</th>
                    <th>Earliest Regional Expiry</th>
                  </tr>
                </thead>
                <tbody>
                  {referencedAssets.map((asset) => {
                    const isBlocking =
                      (slipDelta?.blockingAssetIds.includes(asset.id) ?? false) ||
                      evaluation.blockedAssetIds.includes(asset.id);
                    const minGrantEnd = asset.grants
                      .map((g) => g.validUntilIso)
                      .sort()[0];
                    return (
                      <tr key={asset.id}>
                        <td className="rw-mono">
                          <strong>{asset.code}</strong> · {asset.name}
                        </td>
                        <td>{formatAssetKindLabel(asset.kind)}</td>
                        <td>
                          <span
                            className={`rw-badge ${
                              isBlocking || asset.releaseStatus !== 'SIGNED_VERIFIED'
                                ? 'rw-badge-blocked'
                                : 'rw-badge-cleared'
                            }`}
                          >
                            {isBlocking
                              ? 'Blocking Launch'
                              : formatReleaseStatusLabel(asset.releaseStatus)}
                          </span>
                        </td>
                        <td>{formatShortDate(minGrantEnd, true)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Action Bar: 1-Click +6d Slip Test, Swap CTA, Printable Clearance Packet */}
          <div className="rw-row-between">
            <div className="rw-row-wrap">
              <button
                type="button"
                className="rw-btn rw-btn-crimson rw-btn-xs"
                disabled={busy}
                data-testid="issue-panel-test-slip-6d"
                onClick={() => handleSlipTest(slipDays === 6 ? 0 : 6)}
              >
                {slipDays === 6 ? 'Reset +6d Slip Test' : 'Test +6d Schedule Slip'}
              </button>

              {!effectiveCleared && !activeSwap && (
                <button
                  type="button"
                  className="rw-btn rw-btn-primary rw-btn-xs"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const plan = await callResolver('computeMinCostSwap', {
                        campaignId: view.snapshot.campaignId,
                        targetLaunchIds: [boundLaunch.id],
                      });
                      setSwapPlan(plan);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Compute Min-Cost Swap
                </button>
              )}
            </div>

            <button
              type="button"
              className="rw-btn rw-btn-xs"
              data-testid="issue-panel-export-packet"
              onClick={() => {
                const res = triggerClearancePacketDownload({
                  snapshot: view.snapshot,
                  launch: boundLaunch,
                  evaluation,
                  headEventHash: view.headEventHash,
                  swapPlan: activeSwap,
                  slipDays,
                });
                setNotice(`Exported ${res.filename}`);
              }}
            >
              <IconDownload size={13} />
              <span>Printable Clearance Packet (HTML)</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
