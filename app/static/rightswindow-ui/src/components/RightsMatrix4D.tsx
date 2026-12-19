import React, { useMemo } from 'react';
import type {
  AtomicRightsAsset,
  CampaignClearanceSummary,
  CampaignLaunch,
  CampaignSnapshot,
  Channel,
  ClearanceState,
  Id,
  MatrixCellStatus,
  SlipSimulationResult,
  Territory,
} from '../../../../src/domain/rightswindow/types';
import {
  formatAssetKindLabel,
  formatChannelLabel,
  formatClearanceShort,
  formatShortDate,
  formatTerritoryShort,
  formatUsd,
  getClearanceTone,
} from '../utils/formatters';

const MATRIX_TERRITORIES: Territory[] = ['US', 'UK', 'EU', 'DACH', 'APAC'];
const MATRIX_CHANNELS: Channel[] = ['PAID_SOCIAL', 'WEB', 'BROADCAST', 'PRINT', 'OOH'];

function truncateSvgText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

interface MatrixBucket {
  launch: CampaignLaunch;
  cell: MatrixCellStatus;
  effectiveState: ClearanceState;
  effectiveCleared: boolean;
  isSlippedBlocked: boolean;
}

export interface RightsMatrix4DProps {
  snapshot: CampaignSnapshot;
  clearanceSummary: CampaignClearanceSummary;
  selectedLaunchId: Id;
  selectedAssetId: Id | null;
  slipResult: SlipSimulationResult | null;
  onSelectLaunch: (launchId: Id) => void;
  onSelectAsset: (assetId: Id | null) => void;
  onSimulateRevokeAsset?: (assetId: Id) => void;
}

export function RightsMatrix4D({
  snapshot,
  clearanceSummary,
  selectedLaunchId,
  selectedAssetId,
  slipResult,
  onSelectLaunch,
  onSelectAsset,
  onSimulateRevokeAsset,
}: RightsMatrix4DProps) {
  const slipDeltaByLaunch = useMemo(() => {
    const map = new Map<Id, SlipSimulationResult['launchDeltas'][number]>();
    if (slipResult && slipResult.slipDays !== 0) {
      for (const delta of slipResult.launchDeltas) {
        map.set(delta.launchId, delta);
      }
    }
    return map;
  }, [slipResult]);

  // Build 4D Territory x Channel lookup across active launches
  const cellGrid = useMemo(() => {
    const grid = new Map<string, MatrixBucket[]>();
    for (const launch of snapshot.launches) {
      const ev = clearanceSummary.launchEvaluations[launch.id];
      if (!ev) continue;
      const slipDelta = slipDeltaByLaunch.get(launch.id);
      for (const cell of ev.matrixCells) {
        const key = `${cell.territory}::${cell.channel}`;
        const isSlippedBlocked = Boolean(slipDelta && !slipDelta.isClearedAfter);
        const effectiveState: ClearanceState = slipDelta ? slipDelta.afterState : cell.state;
        const effectiveCleared = slipDelta ? slipDelta.isClearedAfter : cell.isCleared;

        const list = grid.get(key) ?? [];
        list.push({
          launch,
          cell,
          effectiveState,
          effectiveCleared,
          isSlippedBlocked,
        });
        grid.set(key, list);
      }
    }
    return grid;
  }, [snapshot.launches, clearanceSummary.launchEvaluations, slipDeltaByLaunch]);

  // Blast-radius set when an atomic asset is clicked
  const selectedAssetObj = useMemo(
    () => (selectedAssetId ? snapshot.assets.find((a) => a.id === selectedAssetId) ?? null : null),
    [selectedAssetId, snapshot.assets],
  );

  const assetBlastInfo = useMemo(() => {
    if (!selectedAssetObj) return null;
    const usage = clearanceSummary.assetUsageIndex[selectedAssetObj.id];
    const delivIds = new Set(
      usage?.deliverableIds ??
        snapshot.deliverables
          .filter((d) => d.assetIds.includes(selectedAssetObj.id))
          .map((d) => d.id),
    );
    const launchIds = new Set(
      usage?.launchIds ??
        snapshot.launches
          .filter((l) => l.deliverableIds.some((did) => delivIds.has(did)))
          .map((l) => l.id),
    );
    const totalMedia = Array.from(launchIds).reduce((sum, lid) => {
      const l = snapshot.launches.find((x) => x.id === lid);
      return sum + (l?.mediaBudgetUsd ?? 0);
    }, 0);
    return {
      asset: selectedAssetObj,
      delivIds,
      launchIds,
      totalMedia,
    };
  }, [selectedAssetObj, clearanceSummary.assetUsageIndex, snapshot.deliverables, snapshot.launches]);

  // Dependency SVG Coordinates (CampaignLaunch -> CompositeDeliverable -> AtomicRightsAsset)
  const depGraph = useMemo(() => {
    const launches = snapshot.launches;
    const deliverables = snapshot.deliverables;
    // Show all active assets + key pre-cleared backup candidates
    const assets: AtomicRightsAsset[] = snapshot.assets;

    const rowHeightLaunch = 52;
    const rowHeightDeliv = 62;
    const rowHeightAsset = 40;
    const topOffset = 34;

    const svgHeight = Math.max(
      topOffset + launches.length * rowHeightLaunch + 12,
      topOffset + deliverables.length * rowHeightDeliv + 12,
      topOffset + assets.length * rowHeightAsset + 12,
      260,
    );

    const launchPos = new Map<Id, { x: number; y: number; h: number }>();
    launches.forEach((l, i) => {
      launchPos.set(l.id, { x: 14, y: topOffset + i * rowHeightLaunch, h: 42 });
    });

    const delivSpacing = Math.max(
      rowHeightDeliv,
      Math.floor((svgHeight - topOffset - 12) / Math.max(1, deliverables.length)),
    );
    const delivPos = new Map<Id, { x: number; y: number; h: number }>();
    deliverables.forEach((d, i) => {
      delivPos.set(d.id, { x: 326, y: topOffset + i * delivSpacing, h: 46 });
    });

    const assetPos = new Map<Id, { x: number; y: number; h: number }>();
    assets.forEach((a, i) => {
      assetPos.set(a.id, { x: 632, y: topOffset + i * rowHeightAsset, h: 33 });
    });

    return {
      launches,
      deliverables,
      assets,
      svgHeight,
      launchPos,
      delivPos,
      assetPos,
    };
  }, [snapshot.launches, snapshot.deliverables, snapshot.assets]);

  const selectedLaunchEval = clearanceSummary.launchEvaluations[selectedLaunchId];
  const selectedSlipDelta = slipDeltaByLaunch.get(selectedLaunchId);

  return (
    <div className="rw-stack-md">
      {/* Panel 1: 4D Territory x Channel Clearance Matrix */}
      <section className="rw-panel" aria-labelledby="rw-matrix-heading">
        <div className="rw-panel-header">
          <div className="rw-panel-title-group">
            <span className="rw-kicker">4D Territory × Channel Proof Grid</span>
            <h2 id="rw-matrix-heading" className="rw-panel-title">
              Regional Rights Coverage, Headroom &amp; Exclusivity Matrix
            </h2>
          </div>
          <div className="rw-row-wrap">
            <span className="rw-badge rw-badge-cleared">
              <span className="rw-dot rw-dot-cleared" /> Cleared
            </span>
            <span className="rw-badge rw-badge-expiring">
              <span className="rw-dot rw-dot-expiring" /> Tight Window (≤5d)
            </span>
            <span className="rw-badge rw-badge-blocked">
              <span className="rw-dot rw-dot-blocked" /> Legal Block / Tripwire
            </span>
          </div>
        </div>

        <div className="rw-panel-body">
          <div className="rw-matrix-scroll">
            <table className="rw-matrix-grid" aria-label="4D Territory by Channel Rights Matrix">
              <thead>
                <tr>
                  <th scope="col" className="rw-matrix-th">
                    Territory \ Channel
                  </th>
                  {MATRIX_CHANNELS.map((channel) => (
                    <th key={channel} scope="col" className="rw-matrix-th">
                      {formatChannelLabel(channel)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {MATRIX_TERRITORIES.map((territory) => (
                  <tr key={territory}>
                    <th scope="row" className="rw-matrix-row-th">
                      {formatTerritoryShort(territory)}
                      <span className="rw-matrix-row-sub">
                        {territory === 'DACH'
                          ? 'Inherits EU grants'
                          : territory === 'EU'
                            ? 'Covers France/Benelux'
                            : 'Direct regional grant'}
                      </span>
                    </th>
                    {MATRIX_CHANNELS.map((channel) => {
                      const buckets = cellGrid.get(`${territory}::${channel}`) ?? [];
                      if (buckets.length === 0) {
                        return (
                          <td key={channel} className="rw-matrix-td">
                            <div className="rw-matrix-cell-empty">No active flight</div>
                          </td>
                        );
                      }

                      // Prioritize blocked bucket or currently selected launch in multi-launch EU cells
                      const primary =
                        buckets.find((b) => b.launch.id === selectedLaunchId) ??
                        buckets.find((b) => !b.effectiveCleared) ??
                        buckets[0];

                      const tone = getClearanceTone(primary.effectiveState);
                      const isSelected = buckets.some((b) => b.launch.id === selectedLaunchId);
                      const isAssetHit = Boolean(
                        assetBlastInfo &&
                          buckets.some((b) => assetBlastInfo.launchIds.has(b.launch.id)),
                      );
                      const totalCellBudget = buckets.reduce(
                        (s, b) => s + b.cell.mediaBudgetUsd,
                        0,
                      );
                      const codesLabel = buckets
                        .map((b) => b.launch.jiraIssueKey || b.launch.launchCode)
                        .join(', ');

                      const slipDays = slipResult?.slipDays ?? 0;
                      const shiftedHeadroom =
                        primary.cell.headroomDays !== null &&
                        slipDeltaByLaunch.has(primary.launch.id) &&
                        (slipResult?.affectedLaunchIds.includes(primary.launch.id) ?? false)
                          ? primary.cell.headroomDays - slipDays
                          : primary.cell.headroomDays;

                      const cellClasses = [
                        'rw-matrix-cell-btn',
                        tone === 'cleared'
                          ? 'rw-matrix-cell-cleared'
                          : tone === 'expiring'
                            ? 'rw-matrix-cell-expiring'
                            : 'rw-matrix-cell-blocked',
                        isSelected || isAssetHit ? 'rw-matrix-cell-selected' : '',
                      ]
                        .filter(Boolean)
                        .join(' ');

                      return (
                        <td key={channel} className="rw-matrix-td">
                          <button
                            type="button"
                            className={cellClasses}
                            onClick={() => onSelectLaunch(primary.launch.id)}
                            aria-pressed={isSelected}
                            data-testid={`matrix-cell-${territory}-${channel}`}
                          >
                            <span className="rw-cell-top">
                              <span>{codesLabel}</span>
                              <span>{formatUsd(totalCellBudget)}</span>
                            </span>
                            <span className="rw-cell-verdict">
                              {formatClearanceShort(primary.effectiveState)}
                            </span>
                            <span className="rw-cell-meta">
                              {!primary.effectiveCleared && primary.isSlippedBlocked
                                ? `AUD-12 exp ${formatShortDate(primary.cell.earliestExpiryIso)}`
                                : !primary.effectiveCleared &&
                                    primary.effectiveState === 'UNKNOWN_MISSING_RELEASE'
                                  ? 'Fail-closed release hold'
                                  : !primary.effectiveCleared &&
                                      primary.effectiveState === 'BLOCKED_EXCLUSIVITY'
                                    ? 'Competitor exclusivity hold'
                                    : shiftedHeadroom !== null
                                      ? shiftedHeadroom < 0
                                        ? `Overdue ${Math.abs(shiftedHeadroom)}d (${formatShortDate(primary.cell.earliestExpiryIso)})`
                                        : `${shiftedHeadroom}d headroom (${formatShortDate(primary.cell.earliestExpiryIso)})`
                                      : 'Fail-closed hold'}
                            </span>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Panel 2: Interactive SVG Launch -> Deliverable -> Asset Dependency Arcs */}
      <section className="rw-panel" aria-labelledby="rw-dep-heading">
        <div className="rw-panel-header">
          <div className="rw-panel-title-group">
            <span className="rw-kicker">Witness Graph &amp; Asset Blast Radius</span>
            <h2 id="rw-dep-heading" className="rw-panel-title">
              Jira Launch → Composite Deliverable → Atomic Licensed Asset Graph
            </h2>
          </div>
          <div className="rw-row-wrap">
            {assetBlastInfo ? (
              <>
                <span className="rw-badge rw-badge-blocked">
                  Asset Focus: {assetBlastInfo.asset.code} ({assetBlastInfo.launchIds.size} launches ·{' '}
                  {formatUsd(assetBlastInfo.totalMedia)})
                </span>
                {onSimulateRevokeAsset && (
                  <button
                    type="button"
                    className="rw-btn rw-btn-xs"
                    onClick={() => onSimulateRevokeAsset(assetBlastInfo.asset.id)}
                  >
                    Simulate Revocation
                  </button>
                )}
                <button
                  type="button"
                  className="rw-btn rw-btn-xs"
                  onClick={() => onSelectAsset(null)}
                >
                  Clear Asset Filter
                </button>
              </>
            ) : (
              <span className="rw-muted">
                Click any launch or atomic asset node to trace its blast radius
              </span>
            )}
          </div>
        </div>

        <div className="rw-panel-body">
          <div className="rw-svg-frame">
            <svg
              className="rw-dep-svg"
              viewBox={`0 0 880 ${depGraph.svgHeight}`}
              role="img"
              aria-label="Campaign launch to deliverable to atomic asset dependency graph"
            >
              <text x="16" y="20" className="rw-svg-col-label">
                1. Regional Jira Launches ({depGraph.launches.length})
              </text>
              <text x="328" y="20" className="rw-svg-col-label">
                2. Composite Deliverables ({depGraph.deliverables.length})
              </text>
              <text x="634" y="20" className="rw-svg-col-label">
                3. Atomic Licensed Assets ({depGraph.assets.length})
              </text>

              {/* Arcs: Launch -> Deliverable */}
              {depGraph.launches.flatMap((launch) => {
                const lPos = depGraph.launchPos.get(launch.id)!;
                const ev = clearanceSummary.launchEvaluations[launch.id];
                const slipDelta = slipDeltaByLaunch.get(launch.id);
                const effState = slipDelta ? slipDelta.afterState : ev?.clearanceState ?? 'CLEARED';
                const tone = getClearanceTone(effState);

                return launch.deliverableIds.map((delivId) => {
                  const dPos = depGraph.delivPos.get(delivId);
                  if (!dPos) return null;

                  const isHighlighted = assetBlastInfo
                    ? assetBlastInfo.launchIds.has(launch.id) &&
                      assetBlastInfo.delivIds.has(delivId)
                    : launch.id === selectedLaunchId;

                  const x1 = lPos.x + 234;
                  const y1 = lPos.y + lPos.h / 2;
                  const x2 = dPos.x;
                  const y2 = dPos.y + dPos.h / 2;
                  const d = `M ${x1} ${y1} C ${x1 + 44} ${y1}, ${x2 - 44} ${y2}, ${x2} ${y2}`;

                  const arcClass = !isHighlighted
                    ? 'rw-arc-idle'
                    : tone === 'blocked'
                      ? 'rw-arc-blocked'
                      : tone === 'expiring'
                        ? 'rw-arc-expiring'
                        : 'rw-arc-cleared';

                  return <path key={`ld-${launch.id}-${delivId}`} d={d} className={arcClass} />;
                });
              })}

              {/* Arcs: Deliverable -> Asset */}
              {depGraph.deliverables.flatMap((deliv) => {
                const dPos = depGraph.delivPos.get(deliv.id)!;
                return deliv.assetIds.map((assetId) => {
                  const aPos = depGraph.assetPos.get(assetId);
                  if (!aPos) return null;

                  const selectedBlockingAssets = selectedSlipDelta
                    ? selectedSlipDelta.blockingAssetIds
                    : selectedLaunchEval?.blockedAssetIds ?? [];

                  const isSelectedChain =
                    (selectedLaunchEval?.referencedDeliverableIds.includes(deliv.id) ?? false) &&
                    deliv.assetIds.includes(assetId);

                  const isHighlighted = assetBlastInfo
                    ? assetId === assetBlastInfo.asset.id && assetBlastInfo.delivIds.has(deliv.id)
                    : isSelectedChain;

                  const isBlockingEdge =
                    isHighlighted &&
                    (selectedBlockingAssets.includes(assetId) ||
                      (assetBlastInfo?.asset.id === assetId &&
                        (clearanceSummary.assetUsageIndex[assetId]?.blockedLaunchIds.length ?? 0) >
                          0));

                  const x1 = dPos.x + 226;
                  const y1 = dPos.y + dPos.h / 2;
                  const x2 = aPos.x;
                  const y2 = aPos.y + aPos.h / 2;
                  const d = `M ${x1} ${y1} C ${x1 + 40} ${y1}, ${x2 - 40} ${y2}, ${x2} ${y2}`;

                  const arcClass = !isHighlighted
                    ? 'rw-arc-idle'
                    : isBlockingEdge
                      ? 'rw-arc-blocked'
                      : 'rw-arc-cleared';

                  return <path key={`da-${deliv.id}-${assetId}`} d={d} className={arcClass} />;
                });
              })}

              {/* Column 1 Nodes: Regional Jira Launches */}
              {depGraph.launches.map((launch) => {
                const pos = depGraph.launchPos.get(launch.id)!;
                const ev = clearanceSummary.launchEvaluations[launch.id];
                const slipDelta = slipDeltaByLaunch.get(launch.id);
                const effState = slipDelta ? slipDelta.afterState : ev?.clearanceState ?? 'CLEARED';
                const tone = getClearanceTone(effState);
                const isSelected =
                  launch.id === selectedLaunchId ||
                  Boolean(assetBlastInfo?.launchIds.has(launch.id));

                const boxClass = [
                  'rw-svg-node-box',
                  tone === 'blocked'
                    ? 'rw-svg-node-blocked'
                    : tone === 'expiring'
                      ? 'rw-svg-node-expiring'
                      : 'rw-svg-node-cleared',
                  isSelected ? 'rw-svg-node-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                const code = launch.jiraIssueKey || launch.launchCode;
                return (
                  <g
                    key={launch.id}
                    className="rw-svg-node"
                    transform={`translate(${pos.x}, ${pos.y})`}
                    onClick={() => onSelectLaunch(launch.id)}
                    role="button"
                    tabIndex={0}
                    aria-label={`Select launch ${code} ${launch.name}`}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectLaunch(launch.id);
                      }
                    }}
                  >
                    <rect x="0" y="0" width="234" height={pos.h} rx="6" className={boxClass} />
                    <text x="10" y="17" className="rw-svg-title">
                      {code} · {truncateSvgText(launch.name, 23)}
                    </text>
                    <text x="10" y="33" className="rw-svg-sub">
                      {formatUsd(launch.mediaBudgetUsd)} · {formatClearanceShort(effState)}
                    </text>
                  </g>
                );
              })}

              {/* Column 2 Nodes: Composite Deliverables */}
              {depGraph.deliverables.map((deliv) => {
                const pos = depGraph.delivPos.get(deliv.id)!;
                const isSelected = assetBlastInfo
                  ? assetBlastInfo.delivIds.has(deliv.id)
                  : selectedLaunchEval?.referencedDeliverableIds.includes(deliv.id) ?? false;
                const boxClass = [
                  'rw-svg-node-box',
                  isSelected ? 'rw-svg-node-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                return (
                  <g
                    key={deliv.id}
                    transform={`translate(${pos.x}, ${pos.y})`}
                  >
                    <rect x="0" y="0" width="226" height={pos.h} rx="6" className={boxClass} />
                    <text x="10" y="18" className="rw-svg-title">
                      {deliv.code}
                    </text>
                    <text x="10" y="34" className="rw-svg-sub">
                      {truncateSvgText(deliv.name, 32)}
                    </text>
                  </g>
                );
              })}

              {/* Column 3 Nodes: Atomic Rights Assets */}
              {depGraph.assets.map((asset) => {
                const pos = depGraph.assetPos.get(asset.id)!;
                const isFocused = selectedAssetId === asset.id;
                const isBlockingSelected =
                  (selectedSlipDelta?.blockingAssetIds.includes(asset.id) ?? false) ||
                  (selectedLaunchEval?.blockedAssetIds.includes(asset.id) ?? false) ||
                  asset.releaseStatus !== 'SIGNED_VERIFIED';

                const boxClass = [
                  'rw-svg-node-box',
                  isBlockingSelected
                    ? 'rw-svg-node-blocked'
                    : asset.isBackupPoolAsset
                      ? 'rw-svg-node-cleared'
                      : '',
                  isFocused ? 'rw-svg-node-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                const metaLabel = asset.isBackupPoolAsset
                  ? `Backup (${formatUsd(asset.replacementCostUsd)})`
                  : asset.releaseStatus !== 'SIGNED_VERIFIED'
                    ? 'Unsigned Release'
                    : formatAssetKindLabel(asset.kind);

                return (
                  <g
                    key={asset.id}
                    className="rw-svg-node"
                    transform={`translate(${pos.x}, ${pos.y})`}
                    onClick={() => onSelectAsset(isFocused ? null : asset.id)}
                    role="button"
                    tabIndex={0}
                    data-testid={`dep-asset-${asset.code}`}
                    aria-label={`Inspect blast radius for asset ${asset.code} ${asset.name}`}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectAsset(isFocused ? null : asset.id);
                      }
                    }}
                  >
                    <rect x="0" y="0" width="234" height={pos.h} rx="5" className={boxClass} />
                    <text x="9" y="14" className="rw-svg-title">
                      {asset.code} · {truncateSvgText(asset.name, 24)}
                    </text>
                    <text x="9" y="27" className="rw-svg-sub">
                      {metaLabel}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      </section>
    </div>
  );
}
