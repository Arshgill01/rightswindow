import React, { useEffect, useMemo, useState } from 'react';
import type {
  CampaignLaunch,
  CampaignSnapshot,
  ClearanceState,
  LaunchClearanceEvaluation,
  MinCostSwapPlan,
  SlipSimulationResult,
} from '../../../../src/domain/rightswindow/types';
import {
  triggerClearancePacketDownload,
} from '../utils/clearancePacket';
import {
  verifyCertificateInBrowser,
  type BrowserCertificateProof,
} from '../utils/cryptoVerify';
import {
  formatChannelLabel,
  formatClearanceLabel,
  formatShortDate,
  formatTerritoryShort,
  formatUsd,
  formatUsdExact,
  getClearanceTone,
} from '../utils/formatters';
import {
  IconDownload,
  IconShieldCheck,
  IconSwap,
  IconTripwire,
} from './Icons';

export interface EvidenceSheetProps {
  snapshot: CampaignSnapshot;
  launch: CampaignLaunch;
  evaluation: LaunchClearanceEvaluation;
  headEventHash: string;
  slipDays: number;
  slipResult: SlipSimulationResult | null;
  swapPlan: MinCostSwapPlan | null;
  busyAction: string | null;
  isReplayMode: boolean;
  onComputeSwap: () => void;
  onApplySwap: (plan: MinCostSwapPlan) => void;
  onRecordRelease: (assetId: string, releaseRef: string, signerName: string) => void;
  onOpenRiderAudit: () => void;
}

export function EvidenceSheet({
  snapshot,
  launch,
  evaluation,
  headEventHash,
  slipDays,
  slipResult,
  swapPlan,
  busyAction,
  isReplayMode,
  onComputeSwap,
  onApplySwap,
  onRecordRelease,
  onOpenRiderAudit,
}: EvidenceSheetProps) {
  const [certProof, setCertProof] = useState<BrowserCertificateProof | null>(null);
  const [showCertPayload, setShowCertPayload] = useState(false);
  const [downloadedPacket, setDownloadedPacket] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    verifyCertificateInBrowser(evaluation.certificate).then((proof) => {
      if (active) setCertProof(proof);
    });
    return () => {
      active = false;
    };
  }, [evaluation.certificate]);

  const slipDelta = useMemo(
    () =>
      slipResult && slipDays !== 0
        ? slipResult.launchDeltas.find((d) => d.launchId === launch.id) ?? null
        : null,
    [slipResult, slipDays, launch.id],
  );

  const effectiveState: ClearanceState = slipDelta
    ? slipDelta.afterState
    : evaluation.clearanceState;
  const effectiveCleared = slipDelta ? slipDelta.isClearedAfter : evaluation.isCleared;
  const tone = getClearanceTone(effectiveState);

  const activeSwapPlan = swapPlan ?? slipResult?.recommendedSwapPlan ?? null;
  const code = launch.jiraIssueKey || launch.launchCode;

  const effStartIso = slipDelta ? slipDelta.afterStartIso : launch.windowStartIso;
  const effEndIso = slipDelta ? slipDelta.afterEndIso : launch.windowEndIso;

  // Missing signed release assets referenced by this launch
  const unsignedAssets = useMemo(() => {
    return snapshot.assets.filter(
      (a) =>
        evaluation.referencedAssetIds.includes(a.id) &&
        a.releaseStatus !== 'SIGNED_VERIFIED',
    );
  }, [snapshot.assets, evaluation.referencedAssetIds]);

  // 5-Point Plain-English 4D Clearance Checklist
  const hasTerritoryBlock = evaluation.violations.some((v) => v.kind === 'TERRITORY_UNCOVERED');
  const hasChannelBlock = evaluation.violations.some((v) => v.kind === 'CHANNEL_UNCOVERED');
  const hasDateBlock =
    !effectiveCleared &&
    (effectiveState === 'BLOCKED_EXPIRED' ||
      evaluation.violations.some(
        (v) => v.kind === 'WINDOW_EXPIRED' || v.kind === 'WINDOW_NOT_YET_ACTIVE',
      ));
  const hasReleaseBlock = unsignedAssets.length > 0;
  const hasExclusivityBlock = evaluation.hasExclusivityClash;

  const witnessPaths = useMemo(() => {
    if (slipDelta && !slipDelta.isClearedAfter) {
      return [
        {
          path: slipDelta.primaryWitnessPath,
          reason: `Slipped schedule (${formatShortDate(effStartIso)} – ${formatShortDate(effEndIso)}) exceeds ${slipDelta.blockingAssetIds.join(', ')} license expiration (${formatShortDate(evaluation.earliestExpiryIso)}).`,
        },
      ];
    }
    return evaluation.violations.map((v) => ({
      path: v.witness.formattedPath,
      reason: v.reason,
    }));
  }, [slipDelta, effStartIso, effEndIso, evaluation]);

  const handleDownloadPacket = () => {
    const res = triggerClearancePacketDownload({
      snapshot,
      launch,
      evaluation,
      headEventHash,
      swapPlan: activeSwapPlan,
      slipDays,
    });
    setDownloadedPacket(res.filename);
  };

  return (
    <aside className="rw-evidence-col" aria-label="Launch Clearance Evidence Sheet">
      {/* 1. Selected Launch Summary & Workflow Gate Verdict */}
      <div className="rw-evidence-section">
        <div className="rw-launch-header">
          <div>
            <span className="rw-launch-code" data-testid="evidence-launch-code">
              {code}
            </span>
            <h2 className="rw-launch-title">{launch.name}</h2>
          </div>
          <span
            className={`rw-badge ${
              tone === 'cleared'
                ? 'rw-badge-cleared'
                : tone === 'expiring'
                  ? 'rw-badge-expiring'
                  : 'rw-badge-blocked'
            }`}
            data-testid="evidence-clearance-badge"
          >
            {formatClearanceLabel(effectiveState)}
          </span>
        </div>

        <div className="rw-row-between rw-secondary">
          <span>
            Flight: <strong>{formatShortDate(effStartIso)}</strong> –{' '}
            <strong>{formatShortDate(effEndIso, true)}</strong>
          </span>
          <span className="rw-tabular">
            Media: <strong>{formatUsdExact(launch.mediaBudgetUsd)}</strong>
          </span>
        </div>

        <div className="rw-row-between">
          <span className="rw-muted">Jira Gate (rw-clearance-gate):</span>
          <span
            className={`rw-badge ${effectiveCleared ? 'rw-badge-cleared' : 'rw-badge-blocked'}`}
            data-testid="evidence-gate-status"
          >
            {effectiveCleared ? 'TRANSITION ALLOWED' : 'TRANSITION BLOCKED'}
          </span>
        </div>
      </div>

      {/* 2. Plain-English 4D Clearance Checklist */}
      <div className="rw-evidence-section">
        <span className="rw-kicker">4D Clearance Proof Checklist</span>
        <ul className="rw-checklist">
          <li className="rw-check-item">
            <span>
              Territory ({launch.territories.map(formatTerritoryShort).join(', ')})
            </span>
            <span className={`rw-badge ${hasTerritoryBlock ? 'rw-badge-blocked' : 'rw-badge-cleared'}`}>
              {hasTerritoryBlock ? 'Blocked' : 'Covered'}
            </span>
          </li>
          <li className="rw-check-item">
            <span>
              Channels ({launch.channels.map(formatChannelLabel).join(', ')})
            </span>
            <span className={`rw-badge ${hasChannelBlock ? 'rw-badge-blocked' : 'rw-badge-cleared'}`}>
              {hasChannelBlock ? 'Blocked' : 'Covered'}
            </span>
          </li>
          <li className="rw-check-item">
            <span>License Window Headroom</span>
            <span
              className={`rw-badge ${
                hasDateBlock
                  ? 'rw-badge-blocked'
                  : effectiveState === 'EXPIRING_SOON'
                    ? 'rw-badge-expiring'
                    : 'rw-badge-cleared'
              }`}
            >
              {hasDateBlock
                ? `Expired (${formatShortDate(evaluation.earliestExpiryIso)})`
                : evaluation.headroomDays !== null
                  ? `${evaluation.headroomDays - (slipDelta ? slipDays : 0)}d headroom`
                  : 'Verified'}
            </span>
          </li>
          <li className="rw-check-item">
            <span>Signed Talent &amp; Sync Releases</span>
            <span className={`rw-badge ${hasReleaseBlock ? 'rw-badge-blocked' : 'rw-badge-cleared'}`}>
              {hasReleaseBlock ? `${unsignedAssets.map((a) => a.code).join(', ')} Unsigned` : 'All Signed'}
            </span>
          </li>
          <li className="rw-check-item">
            <span>Competitor Exclusivity</span>
            <span
              className={`rw-badge ${hasExclusivityBlock ? 'rw-badge-blocked' : 'rw-badge-cleared'}`}
            >
              {hasExclusivityBlock ? 'Category Clash' : 'Zero Conflicts'}
            </span>
          </li>
        </ul>
      </div>

      {/* 3. Exact Witness Path & Fail-Closed Release Attestation */}
      {witnessPaths.length > 0 && (
        <div className="rw-evidence-section">
          <span className="rw-kicker">Blocking Witness Path</span>
          {witnessPaths.slice(0, 3).map((w, idx) => (
            <div key={`${w.path}-${idx}`} className="rw-witness-box" data-testid="evidence-witness-box">
              <div className="rw-row-wrap">
                <IconTripwire size={14} />
                <span className="rw-witness-path">{w.path}</span>
              </div>
              <div>{w.reason}</div>
            </div>
          ))}

          {unsignedAssets.map((asset) => (
            <div key={asset.id} className="rw-cert-box">
              <div className="rw-row-between">
                <strong>Fail-Closed Release Hold: {asset.code}</strong>
                <span className="rw-badge rw-badge-blocked">{asset.releaseStatus}</span>
              </div>
              <div className="rw-secondary">{asset.name} ({asset.licensor})</div>
              <button
                type="button"
                className="rw-btn rw-btn-primary rw-btn-full"
                disabled={Boolean(busyAction) || isReplayMode}
                data-testid={`btn-verify-release-${asset.code}`}
                onClick={() =>
                  onRecordRelease(
                    asset.id,
                    `REL-2026-${asset.code}`,
                    `${asset.licensor} Authorized Signatory`,
                  )
                }
              >
                Record Signed Release Attestation ({asset.code})
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 4. Side-by-Side $1,200 Asset Swap vs $1.4M Carve-Out Decision Card */}
      <div className="rw-evidence-section">
        <div className="rw-row-between">
          <span className="rw-kicker">Min-Cost Swap vs Territory Carve-Out</span>
          <button
            type="button"
            className="rw-btn rw-btn-xs rw-btn-primary"
            disabled={Boolean(busyAction)}
            data-testid="evidence-compute-swap-btn"
            onClick={onComputeSwap}
          >
            <IconSwap size={13} />
            <span>Compute Min-Cost Swap</span>
          </button>
        </div>

        {activeSwapPlan && activeSwapPlan.initialBlockedLaunchIds.length > 0 ? (
          <div className="rw-stack-sm" data-testid="swap-decision-comparison">
            <div className="rw-decision-grid">
              {/* Column A: Optimal Pre-Cleared Asset Swap */}
              <div className="rw-decision-card rw-decision-card-recommended">
                <div>
                  <span className="rw-badge rw-badge-cleared">
                    {activeSwapPlan.bestSwapPlan.optimalityProven
                      ? 'B&B Optimal Swap'
                      : 'Backup Swap'}
                  </span>
                  <div className="rw-decision-price">
                    {activeSwapPlan.bestSwapPlan.status === 'OPTIMAL'
                      ? `${formatUsdExact(activeSwapPlan.bestSwapPlan.totalSwapCostUsd)} Swap`
                      : 'Release Required'}
                  </div>
                  <div className="rw-secondary">
                    {activeSwapPlan.bestSwapPlan.swaps.length > 0
                      ? activeSwapPlan.bestSwapPlan.swaps
                          .map((s) => `${s.fromAssetCode} → ${s.toAssetCode}`)
                          .join(', ')
                      : 'Verify unsigned release first'}
                  </div>
                </div>
                <div>
                  <strong>
                    Saves {formatUsd(activeSwapPlan.bestSwapPlan.mediaProtectedUsd)}
                    {activeSwapPlan.bestSwapPlan.roiMultiple
                      ? ` · ${activeSwapPlan.bestSwapPlan.roiMultiple.toLocaleString('en-US')}× ROI`
                      : ''}
                  </strong>
                  <div className="rw-muted">
                    Restores {activeSwapPlan.bestSwapPlan.restoredLaunchIds.length} blocked launch
                    {activeSwapPlan.bestSwapPlan.restoredLaunchIds.length === 1 ? '' : 'es'}
                  </div>
                </div>
              </div>

              {/* Column B: $0 Territory / Channel Carve-Out */}
              <div className="rw-decision-card">
                <div>
                  <span className="rw-badge rw-badge-neutral">Drop Territory Slices</span>
                  <div className="rw-decision-price">
                    {formatUsd(activeSwapPlan.bestCarveOutPlan.totalMediaLossUsd)} Carve-Out
                  </div>
                  <div className="rw-secondary">$0 incremental license fee</div>
                </div>
                <div>
                  <strong>
                    Sacrifices {formatUsd(activeSwapPlan.bestCarveOutPlan.totalMediaLossUsd)} reach
                  </strong>
                  <div className="rw-muted">
                    Drops {activeSwapPlan.bestCarveOutPlan.slices.length} regional slice
                    {activeSwapPlan.bestCarveOutPlan.slices.length === 1 ? '' : 's'}
                  </div>
                </div>
              </div>
            </div>

            {activeSwapPlan.bestSwapPlan.swaps.length > 0 && (
              <button
                type="button"
                className="rw-btn rw-btn-emerald rw-btn-full"
                disabled={Boolean(busyAction) || isReplayMode}
                data-testid="btn-apply-min-cost-swap"
                onClick={() => onApplySwap(activeSwapPlan)}
              >
                <IconSwap size={14} />
                <span>
                  Apply {formatUsdExact(activeSwapPlan.bestSwapPlan.totalSwapCostUsd)} Swap (
                  {activeSwapPlan.bestSwapPlan.swaps
                    .map((s) => `${s.fromAssetCode} → ${s.toAssetCode}`)
                    .join(', ')}
                  )
                </span>
              </button>
            )}
          </div>
        ) : (
          <div className="rw-muted">
            {effectiveCleared
              ? 'All required 4D rights slices on this launch are currently cleared. Slip Germany +6d or select APAC MKT-102 to compare swap vs carve-out.'
              : 'Click Compute Min-Cost Swap to run exact Branch-and-Bound replacement search.'}
          </div>
        )}
      </div>

      {/* 5. Browser-Verified SHA-256 Clearance Certificate */}
      <div className="rw-evidence-section">
        <div className="rw-cert-box" data-testid="clearance-certificate-card">
          <div className="rw-row-between">
            <span className="rw-kicker">Clearance Certificate ({evaluation.certificate.version})</span>
            <span
              className={`rw-badge ${
                certProof?.valid !== false ? 'rw-badge-cleared' : 'rw-badge-blocked'
              }`}
              data-testid="cert-sha256-badge"
            >
              <IconShieldCheck size={13} />
              <span>
                {certProof
                  ? certProof.valid
                    ? 'Web Crypto SHA-256 Verified'
                    : 'Digest Mismatch'
                  : 'Verifying SHA-256...'}
              </span>
            </span>
          </div>

          <div className="rw-hash-pill" title={evaluation.certificate.digestSha256}>
            SHA-256: {evaluation.certificate.digestSha256.slice(0, 28)}...
            {evaluation.certificate.digestSha256.slice(-8)}
          </div>

          <div className="rw-row-between">
            <span className="rw-muted">Snapshot Rev #{evaluation.certificate.snapshotRevision}</span>
            <button
              type="button"
              className="rw-btn rw-btn-xs"
              onClick={() => setShowCertPayload((prev) => !prev)}
            >
              {showCertPayload ? 'Hide Canonical JSON' : 'Inspect Canonical JSON'}
            </button>
          </div>

          {showCertPayload && (
            <pre className="rw-code-block">{evaluation.certificate.canonicalPayload}</pre>
          )}
        </div>
      </div>

      {/* 6. Agency Rider Audit & Printable Clearance Packet Export */}
      <div className="rw-evidence-section">
        <div className="rw-stack-sm">
          <button
            type="button"
            className="rw-btn rw-btn-full"
            onClick={onOpenRiderAudit}
            data-testid="evidence-open-rider-btn"
          >
            Red-Team Agency Amendment Rider
          </button>
          <button
            type="button"
            className="rw-btn rw-btn-full"
            onClick={handleDownloadPacket}
            data-testid="btn-export-clearance-packet"
          >
            <IconDownload size={14} />
            <span>Export Printable Clearance Packet (HTML)</span>
          </button>
          {downloadedPacket && (
            <div className="rw-badge rw-badge-cleared" data-testid="packet-export-receipt">
              Exported {downloadedPacket}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
