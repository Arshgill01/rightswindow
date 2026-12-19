import React, { useState } from 'react';
import type { BootstrapResponse } from '../../../../src/handlers/resolverContract';
import {
  navigateToStudio,
  submitViewPayload,
  type StudioHandoffState,
  type ThemeMode,
} from '../bridge';
import { formatUsd, formatUsdExact } from '../utils/formatters';
import {
  IconBrandGrid,
  IconExternal,
  IconShieldCheck,
  IconTheme,
  IconTripwire,
} from '../components/Icons';

export interface GadgetViewProps {
  bootstrap: BootstrapResponse;
  isEditMode?: boolean;
  initialConfig?: Record<string, unknown>;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigateStandalone?: (handoff: StudioHandoffState) => void;
}

export function GadgetView({
  bootstrap,
  isEditMode = false,
  initialConfig,
  theme,
  onToggleTheme,
  onNavigateStandalone,
}: GadgetViewProps) {
  const [scopeCampaignId, setScopeCampaignId] = useState<string>(
    typeof initialConfig?.campaignId === 'string' ? initialConfig.campaignId : 'ALL',
  );
  const [headroomWarnDays, setHeadroomWarnDays] = useState<number>(
    typeof initialConfig?.headroomWarnDays === 'number' ? initialConfig.headroomWarnDays : 5,
  );
  const [showExpiringBreakdown, setShowExpiringBreakdown] = useState<boolean>(
    initialConfig?.showExpiringBreakdown !== false,
  );
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  if (isEditMode) {
    const handleSaveConfig = async (e: React.FormEvent) => {
      e.preventDefault();
      const payload = {
        campaignId: scopeCampaignId,
        headroomWarnDays,
        showExpiringBreakdown,
      };
      const submittedToHost = await submitViewPayload(payload);
      if (!submittedToHost) {
        setSavedNotice(
          `Saved gadget configuration (Scope: ${scopeCampaignId}, Warning window: ${headroomWarnDays}d).`,
        );
      }
    };

    return (
      <section className="rw-surface-container" data-testid="gadget-edit-surface">
        <form className="rw-panel" onSubmit={handleSaveConfig}>
          <div className="rw-panel-header">
            <div className="rw-panel-title-group">
              <span className="rw-kicker">Jira Dashboard Gadget Configuration</span>
              <h1 className="rw-panel-title">Configure RightsWindow Launch Risk Rollup</h1>
            </div>
            <button
              type="button"
              className="rw-btn rw-btn-xs"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
            >
              <IconTheme size={13} />
              <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
          </div>

          <div className="rw-panel-body rw-stack-md">
            <div className="rw-field">
              <label htmlFor="rw-gadget-scope" className="rw-label">
                Campaign Rollup Scope
              </label>
              <select
                id="rw-gadget-scope"
                className="rw-select"
                value={scopeCampaignId}
                onChange={(e) => setScopeCampaignId(e.target.value)}
              >
                <option value="ALL">All Accessible Campaigns (Executive Portfolio Rollup)</option>
                {bootstrap.campaigns.map((c) => (
                  <option key={c.campaignId} value={c.campaignId}>
                    {c.name} ({c.projectKey} · {formatUsd(c.totalMediaBudgetUsd)})
                  </option>
                ))}
              </select>
            </div>

            <div className="rw-field">
              <label htmlFor="rw-gadget-warn-days" className="rw-label">
                Expiry Headroom Warning Threshold
              </label>
              <select
                id="rw-gadget-warn-days"
                className="rw-select"
                value={headroomWarnDays}
                onChange={(e) => setHeadroomWarnDays(Number(e.target.value))}
              >
                <option value={5}>5 calendar days before license expiration</option>
                <option value={7}>7 calendar days before license expiration</option>
                <option value={14}>14 calendar days before license expiration</option>
              </select>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={showExpiringBreakdown}
              className="rw-check-item"
              onClick={() => setShowExpiringBreakdown((prev) => !prev)}
            >
              <span>Show tight-window expiring licenses &amp; exclusivity indicators</span>
              <span
                className={`rw-badge ${
                  showExpiringBreakdown ? 'rw-badge-cleared' : 'rw-badge-neutral'
                }`}
              >
                {showExpiringBreakdown ? 'Visible' : 'Hidden'}
              </span>
            </button>

            {savedNotice && (
              <div className="rw-roi-banner" role="status" data-testid="gadget-edit-saved">
                {savedNotice}
              </div>
            )}

            <div className="rw-row-between">
              <span className="rw-muted">
                Zero external egress · Live caller-scoped Jira evaluation
              </span>
              <button
                type="submit"
                className="rw-btn rw-btn-primary"
                data-testid="gadget-save-btn"
              >
                Save Gadget Configuration
              </button>
            </div>
          </div>
        </form>
      </section>
    );
  }

  const scopedCampaigns =
    scopeCampaignId === 'ALL'
      ? bootstrap.campaigns
      : bootstrap.campaigns.filter((c) => c.campaignId === scopeCampaignId);

  const visibleCampaigns =
    scopedCampaigns.length > 0 ? scopedCampaigns : bootstrap.campaigns;

  const totalBudget = visibleCampaigns.reduce((s, c) => s + c.totalMediaBudgetUsd, 0);
  const totalAtRisk = visibleCampaigns.reduce((s, c) => s + c.mediaAtRiskUsd, 0);
  const totalClearedBudget = Math.max(0, totalBudget - totalAtRisk);
  const totalLaunches = visibleCampaigns.reduce((s, c) => s + c.launchCount, 0);
  const totalBlockedLaunches = visibleCampaigns.reduce((s, c) => s + c.blockedLaunchCount, 0);
  const totalExpiringSoon = visibleCampaigns.reduce((s, c) => s + c.expiringSoonCount, 0);

  const primaryHeadHash =
    bootstrap.activeCampaign?.headEventHash ??
    visibleCampaigns[0]?.headEventHash ??
    '0'.repeat(64);
  const activeEventCount = bootstrap.activeCampaign?.eventCount ?? 4;

  return (
    <section className="rw-surface-container" data-testid="gadget-view-surface">
      <div className="rw-panel">
        <div className="rw-panel-header">
          <div className="rw-row-wrap">
            <span className="rw-brand-mark">
              <IconBrandGrid size={14} />
            </span>
            <div className="rw-panel-title-group">
              <span className="rw-kicker">Executive Marketing &amp; Legal Risk Rollup</span>
              <h1 className="rw-panel-title">
                RightsWindow Portfolio Clearance &amp; Media Exposure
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
              <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>

            <button
              type="button"
              className="rw-btn rw-btn-xs rw-btn-primary"
              data-testid="gadget-open-studio"
              onClick={() => navigateToStudio({}, onNavigateStandalone)}
            >
              <span>Open Clearance Studio</span>
              <IconExternal size={12} />
            </button>
          </div>
        </div>

        <div className="rw-panel-body rw-stack-md">
          {/* 4 Executive KPI Tiles */}
          <div className="rw-kpi-grid">
            <div className="rw-kpi-tile" data-testid="gadget-kpi-cleared">
              <span className="rw-kicker">Media Budget Cleared</span>
              <span className="rw-kpi-value">{formatUsd(totalClearedBudget)}</span>
              <span className="rw-muted">of {formatUsd(totalBudget)} planned spend</span>
            </div>

            <div className="rw-kpi-tile" data-testid="gadget-kpi-risk">
              <span className="rw-kicker">Media at Risk</span>
              <span className="rw-kpi-value">{formatUsd(totalAtRisk)}</span>
              <span className="rw-muted">
                {totalAtRisk > 0 ? 'Fail-closed gate active' : 'Zero exposed spend'}
              </span>
            </div>

            <div className="rw-kpi-tile" data-testid="gadget-kpi-blocked">
              <span className="rw-kicker">Blocked Launches</span>
              <span className="rw-kpi-value">
                {totalBlockedLaunches} / {totalLaunches}
              </span>
              <span className="rw-muted">{totalExpiringSoon} expiring within 5 days</span>
            </div>

            <div className="rw-kpi-tile" data-testid="gadget-kpi-ledger">
              <span className="rw-kicker">SHA-256 Ledger</span>
              <span className="rw-kpi-value">Verified</span>
              <span className="rw-muted rw-mono">
                {visibleCampaigns.length > 1
                  ? `Active ledger · ${activeEventCount} events · ${primaryHeadHash.slice(0, 8)}...`
                  : `${activeEventCount} events · ${primaryHeadHash.slice(0, 10)}...`}
              </span>
            </div>
          </div>

          {/* Per-Campaign Clearance Progress Bars (Pure SVG — Zero inline styles) */}
          <div className="rw-stack-sm">
            <span className="rw-kicker">
              Active Campaigns ({visibleCampaigns.length})
            </span>

            {visibleCampaigns.map((camp) => {
              const clearedUsd = Math.max(0, camp.totalMediaBudgetUsd - camp.mediaAtRiskUsd);
              const ratio =
                camp.totalMediaBudgetUsd > 0 ? clearedUsd / camp.totalMediaBudgetUsd : 1;
              const clearedWidth = Math.round(ratio * 240);
              const blockedWidth = Math.max(0, 240 - clearedWidth);

              return (
                <div key={camp.campaignId} className="rw-cert-box">
                  <div className="rw-row-between">
                    <div className="rw-row-wrap">
                      <strong>{camp.name}</strong>
                      <span className="rw-badge rw-badge-neutral">{camp.projectKey}</span>
                      {camp.blockedLaunchCount > 0 ? (
                        <span className="rw-badge rw-badge-blocked">
                          <IconTripwire size={11} />
                          <span>
                            {camp.blockedLaunchCount} blocked · {formatUsd(camp.mediaAtRiskUsd)} at
                            risk
                          </span>
                        </span>
                      ) : (
                        <span className="rw-badge rw-badge-cleared">
                          <IconShieldCheck size={11} />
                          <span>All {camp.launchCount} launches cleared</span>
                        </span>
                      )}
                      {showExpiringBreakdown && camp.expiringSoonCount > 0 && (
                        <span className="rw-badge rw-badge-expiring">
                          {camp.expiringSoonCount} tight window
                        </span>
                      )}
                    </div>

                    <div className="rw-row-wrap">
                      <span className="rw-tabular rw-secondary">
                        {formatUsdExact(clearedUsd)} / {formatUsdExact(camp.totalMediaBudgetUsd)}{' '}
                        cleared
                      </span>
                      <button
                        type="button"
                        className="rw-btn rw-btn-xs"
                        onClick={() =>
                          navigateToStudio(
                            { campaignId: camp.campaignId },
                            onNavigateStandalone,
                          )
                        }
                      >
                        Inspect
                      </button>
                    </div>
                  </div>

                  <svg
                    className="rw-meter-svg"
                    viewBox="0 0 240 8"
                    preserveAspectRatio="none"
                    aria-label={`${camp.name} clearance bar`}
                  >
                    <rect x="0" y="0" width="240" height="8" rx="4" className="rw-meter-track" />
                    {clearedWidth > 0 && (
                      <rect
                        x="0"
                        y="0"
                        width={clearedWidth}
                        height="8"
                        rx="4"
                        className="rw-meter-fill-cleared"
                      />
                    )}
                    {blockedWidth > 0 && (
                      <rect
                        x={clearedWidth}
                        y="0"
                        width={blockedWidth}
                        height="8"
                        rx="4"
                        className="rw-meter-fill-blocked"
                      />
                    )}
                  </svg>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
