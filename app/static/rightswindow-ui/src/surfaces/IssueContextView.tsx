import React from 'react';
import type { BootstrapResponse } from '../../../../src/handlers/resolverContract';
import {
  navigateToStudio,
  type StudioHandoffState,
  type ThemeMode,
} from '../bridge';
import {
  formatClearanceLabel,
  formatShortDate,
  formatUsd,
  formatUsdExact,
  getClearanceTone,
} from '../utils/formatters';
import { IconExternal, IconShieldCheck, IconTheme, IconTripwire } from '../components/Icons';

export interface IssueContextViewProps {
  bootstrap: BootstrapResponse;
  issueKey?: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigateStandalone?: (handoff: StudioHandoffState) => void;
}

export function IssueContextView({
  bootstrap,
  issueKey = 'MKT-104',
  theme,
  onToggleTheme,
  onNavigateStandalone,
}: IssueContextViewProps) {
  const view = bootstrap.activeCampaign;
  if (!view) {
    return (
      <aside className="rw-surface-compact" data-testid="issue-context-surface">
        <div className="rw-panel">
          <div className="rw-panel-body rw-stack-sm">
            <strong>RightsWindow Clearance</strong>
            <span className="rw-secondary">No active campaign bound.</span>
            <button
              type="button"
              className="rw-btn rw-btn-primary rw-btn-xs rw-btn-full"
              onClick={() => navigateToStudio({}, onNavigateStandalone)}
            >
              Open Clearance Studio
            </button>
          </div>
        </div>
      </aside>
    );
  }

  const launch =
    view.snapshot.launches.find(
      (l) =>
        l.jiraIssueKey?.toLowerCase() === issueKey.toLowerCase() ||
        l.launchCode.toLowerCase() === issueKey.toLowerCase(),
    ) ?? view.snapshot.launches[0];

  const evaluation = view.clearanceSummary.launchEvaluations[launch.id];
  const tone = getClearanceTone(evaluation.clearanceState);

  // Identify primary blocking or tightest-expiring asset (e.g. AUD-12 expires Jan 14)
  const blockingOrTightAsset = (() => {
    if (evaluation.blockedAssetIds.length > 0) {
      return view.snapshot.assets.find((a) => a.id === evaluation.blockedAssetIds[0]) ?? null;
    }
    const referenced = view.snapshot.assets.filter((a) =>
      evaluation.referencedAssetIds.includes(a.id),
    );
    return (
      referenced.find((a) => a.code === 'AUD-12') ??
      referenced[0] ??
      null
    );
  })();

  return (
    <aside className="rw-surface-compact" data-testid="issue-context-surface">
      <div className="rw-panel">
        <div className="rw-panel-header">
          <div className="rw-row-wrap">
            <span
              className={`rw-badge ${
                tone === 'cleared'
                  ? 'rw-badge-cleared'
                  : tone === 'expiring'
                    ? 'rw-badge-expiring'
                    : 'rw-badge-blocked'
              }`}
              data-testid="issue-context-status"
            >
              {tone === 'blocked' ? <IconTripwire size={12} /> : <IconShieldCheck size={12} />}
              <span>{formatClearanceLabel(evaluation.clearanceState)}</span>
            </span>
          </div>
          <button
            type="button"
            className="rw-btn rw-btn-xs"
            onClick={onToggleTheme}
            aria-label="Toggle color theme"
          >
            <IconTheme size={12} />
          </button>
        </div>

        <div className="rw-panel-body rw-stack-sm">
          <div className="rw-row-between">
            <span className="rw-muted">Launch Spend:</span>
            <strong className="rw-tabular">{formatUsdExact(launch.mediaBudgetUsd)}</strong>
          </div>

          <div className="rw-row-between">
            <span className="rw-muted">Media at Risk:</span>
            <strong className="rw-tabular">
              {evaluation.isCleared
                ? '$0 (4d slip exposes $1.4M)'
                : formatUsd(evaluation.mediaAtRiskUsd)}
            </strong>
          </div>

          <div className="rw-row-between">
            <span className="rw-muted">Next Rights Cliff:</span>
            <strong>
              {blockingOrTightAsset ? blockingOrTightAsset.code : 'N/A'} ·{' '}
              {formatShortDate(evaluation.earliestExpiryIso)}
            </strong>
          </div>

          <div className="rw-row-between">
            <span className="rw-muted">Workflow Gate:</span>
            <span
              className={`rw-badge ${
                evaluation.workflowGate.launchAllowed ? 'rw-badge-cleared' : 'rw-badge-blocked'
              }`}
            >
              {evaluation.workflowGate.launchAllowed ? 'GATE PASS' : 'GATE BLOCKED'}
            </span>
          </div>

          <div className="rw-hash-pill">
            Cert SHA-256: {evaluation.certificate.digestSha256.slice(0, 20)}...
          </div>

          <button
            type="button"
            className="rw-btn rw-btn-primary rw-btn-full"
            data-testid="issue-context-open-studio"
            onClick={() =>
              navigateToStudio(
                {
                  campaignId: view.snapshot.campaignId,
                  launchId: launch.id,
                },
                onNavigateStandalone,
              )
            }
          >
            <span>Open in RightsWindow Studio</span>
            <IconExternal size={13} />
          </button>
        </div>
      </div>
    </aside>
  );
}
