import React, { useMemo, useRef, useState } from 'react';
import type {
  CampaignClearanceSummary,
  CampaignSnapshot,
  ClearanceState,
  Id,
  IsoDate,
  MinCostSwapPlan,
  SlipSimulationResult,
} from '../../../../src/domain/rightswindow/types';
import {
  addDaysIso,
  daysBetweenIso,
  formatShortDate,
  formatUsd,
  formatUsdExact,
  getClearanceTone,
} from '../utils/formatters';
import { IconSwap, IconTripwire } from './Icons';

export interface LaunchTimelineSvgProps {
  snapshot: CampaignSnapshot;
  clearanceSummary: CampaignClearanceSummary;
  selectedLaunchId: Id;
  anchorLaunchId: Id;
  slipDays: number;
  cascadeDependents: boolean;
  slipResult: SlipSimulationResult | null;
  computedSwapPlan?: MinCostSwapPlan | null;
  busy?: boolean;
  isReplayMode?: boolean;
  onSelectLaunch: (launchId: Id) => void;
  onSlipChange: (anchorLaunchId: Id, nextSlipDays: number) => void;
  onToggleCascade: (cascade: boolean) => void;
  onComputeSwap: () => void;
  onApplySwap?: (plan: MinCostSwapPlan) => void;
}

const LEFT_LABEL_WIDTH = 248;
const RIGHT_PADDING = 28;
const SVG_WIDTH = 920;
const TRACK_WIDTH = SVG_WIDTH - LEFT_LABEL_WIDTH - RIGHT_PADDING;
const ROW_HEIGHT = 35;
const TOP_HEADER = 40;

function truncateLabel(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

export function LaunchTimelineSvg({
  snapshot,
  clearanceSummary,
  selectedLaunchId,
  anchorLaunchId,
  slipDays,
  cascadeDependents,
  slipResult,
  computedSwapPlan,
  busy = false,
  isReplayMode = false,
  onSelectLaunch,
  onSlipChange,
  onToggleCascade,
  onComputeSwap,
  onApplySwap,
}: LaunchTimelineSvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragState, setDragState] = useState<{
    launchId: Id;
    startClientX: number;
    initialSlipDays: number;
  } | null>(null);

  // Compute timeline domain [minDate - 2d, maxDate + 8d] and primary tripwire expiry
  const timelineDomain = useMemo(() => {
    const starts = snapshot.launches.map((l) => l.windowStartIso).sort();
    const ends = snapshot.launches.map((l) => l.windowEndIso).sort();
    const minStart = addDaysIso(starts[0] ?? snapshot.referenceDateIso, -1);
    const maxEnd = addDaysIso(ends[ends.length - 1] ?? snapshot.referenceDateIso, 6);
    const totalDays = Math.max(14, daysBetweenIso(minStart, maxEnd));

    // Find tightest / hero tripwire asset expiry (e.g. AUD-12 expiring 2026-01-14)
    let tripwireIso: IsoDate | null = null;
    let tripwireLabel = 'License Cliff';

    if (slipResult && slipResult.tripwireAssets.length > 0 && slipResult.tripwireAssets[0].expiryIso) {
      const hit = slipResult.tripwireAssets[0];
      tripwireIso = hit.expiryIso;
      tripwireLabel = `${hit.assetCode} Expiry: ${formatShortDate(hit.expiryIso)}`;
    } else {
      const activeAssetIds = new Set(snapshot.deliverables.flatMap((d) => d.assetIds));
      const aud12 = snapshot.assets.find((a) => a.code === 'AUD-12' && activeAssetIds.has(a.id));
      const emeaGrant = aud12?.grants.find((g) => g.territories.includes('DACH') || g.territories.includes('EU'));
      if (aud12 && emeaGrant) {
        tripwireIso = emeaGrant.validUntilIso;
        tripwireLabel = `${aud12.code} Expiry: ${formatShortDate(emeaGrant.validUntilIso)}`;
      } else {
        // Fallback to earliest expiring launch evaluation inside window
        const candidateExpiries = Object.values(clearanceSummary.launchEvaluations)
          .map((e) => e.earliestExpiryIso)
          .filter((iso): iso is IsoDate => Boolean(iso && iso >= minStart && iso <= maxEnd))
          .sort();
        if (candidateExpiries[0]) {
          tripwireIso = candidateExpiries[0];
          tripwireLabel = `Rights Expiry: ${formatShortDate(candidateExpiries[0])}`;
        }
      }
    }

    const tickDates: IsoDate[] = [];
    const step = totalDays > 26 ? 4 : 2;
    for (let d = 0; d <= totalDays; d += step) {
      tickDates.push(addDaysIso(minStart, d));
    }

    return {
      minStart,
      maxEnd,
      totalDays,
      tripwireIso,
      tripwireLabel,
      tickDates,
    };
  }, [snapshot, clearanceSummary.launchEvaluations, slipResult]);

  const dateToX = (iso: IsoDate): number => {
    const offset = daysBetweenIso(timelineDomain.minStart, iso);
    const ratio = Math.max(0, Math.min(1, offset / timelineDomain.totalDays));
    return LEFT_LABEL_WIDTH + ratio * TRACK_WIDTH;
  };

  const slipDeltaMap = useMemo(() => {
    const m = new Map<Id, SlipSimulationResult['launchDeltas'][number]>();
    if (slipResult && slipDays !== 0) {
      for (const d of slipResult.launchDeltas) {
        m.set(d.launchId, d);
      }
    }
    return m;
  }, [slipResult, slipDays]);

  const handlePointerDown = (e: React.PointerEvent<SVGGElement>, launchId: Id) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    onSelectLaunch(launchId);
    const baseSlip = launchId === anchorLaunchId ? slipDays : 0;
    setDragState({
      launchId,
      startClientX: e.clientX,
      initialSlipDays: baseSlip,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragState || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const scaleX = SVG_WIDTH / Math.max(1, rect.width);
    const pxPerDay = TRACK_WIDTH / timelineDomain.totalDays;
    const deltaSvgPx = (e.clientX - dragState.startClientX) * scaleX;
    const deltaDays = Math.round(deltaSvgPx / Math.max(1, pxPerDay));
    const clamped = Math.max(-4, Math.min(12, dragState.initialSlipDays + deltaDays));
    if (clamped !== slipDays || dragState.launchId !== anchorLaunchId) {
      onSlipChange(dragState.launchId, clamped);
    }
  };

  const handlePointerUp = () => {
    if (dragState) {
      setDragState(null);
    }
  };

  const anchorLaunch =
    snapshot.launches.find((l) => l.id === anchorLaunchId) ?? snapshot.launches[0];
  const anchorCode = anchorLaunch ? anchorLaunch.jiraIssueKey || anchorLaunch.launchCode : 'MKT-104';

  const svgHeight = TOP_HEADER + snapshot.launches.length * ROW_HEIGHT + 10;
  const tripwireX =
    timelineDomain.tripwireIso &&
    timelineDomain.tripwireIso >= timelineDomain.minStart &&
    timelineDomain.tripwireIso <= timelineDomain.maxEnd
      ? dateToX(addDaysIso(timelineDomain.tripwireIso, 1))
      : null;

  const newlyBlockedCount = slipResult?.newlyBlockedLaunchIds.length ?? 0;
  const newlyExposedUsd = slipResult?.newlyExposedMediaUsd ?? 0;
  const hasComputedSwap = Boolean(
    computedSwapPlan &&
      computedSwapPlan.bestSwapPlan.swaps.length > 0 &&
      onApplySwap,
  );
  const computedSwapPairs = computedSwapPlan
    ? computedSwapPlan.bestSwapPlan.swaps
        .map((s) => `${s.fromAssetCode} → ${s.toAssetCode}`)
        .join(', ')
    : '';
  const computedSwapCost = computedSwapPlan
    ? formatUsdExact(computedSwapPlan.bestSwapPlan.totalSwapCostUsd)
    : '';
  const computedSwapSaved = computedSwapPlan
    ? formatUsd(computedSwapPlan.bestSwapPlan.mediaProtectedUsd)
    : '';
  const computedSwapRoi =
    computedSwapPlan?.bestSwapPlan.roiMultiple
      ? `${computedSwapPlan.bestSwapPlan.roiMultiple.toLocaleString('en-US')}× ROI`
      : '';

  return (
    <section className="rw-panel" aria-labelledby="rw-timeline-heading">
      <div className="rw-panel-header">
        <div className="rw-panel-title-group">
          <span className="rw-kicker">Interactive Drag-to-Slip Schedule Simulator</span>
          <h2 id="rw-timeline-heading" className="rw-panel-title">
            Regional Launch Windows &amp; Expiry Tripwires
          </h2>
        </div>

        <div className="rw-stepper-controls" role="group" aria-label="Launch date slip controls">
          <label className="rw-row-wrap" htmlFor="rw-slip-anchor-select">
            <span className="rw-sr-only">Anchor launch</span>
            <select
              id="rw-slip-anchor-select"
              className="rw-select rw-stepper-select"
              value={anchorLaunchId}
              onChange={(e) => onSlipChange(e.target.value, slipDays)}
            >
              {snapshot.launches.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.jiraIssueKey || l.launchCode} · {l.name}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="rw-btn rw-btn-xs"
            onClick={() => onSlipChange(anchorLaunchId, Math.max(-4, slipDays - 1))}
            aria-label={`Shift ${anchorCode} earlier by 1 day`}
          >
            -1d
          </button>
          <span className="rw-badge rw-badge-neutral rw-mono" data-testid="slip-days-readout">
            {slipDays > 0 ? `+${slipDays}d` : `${slipDays}d`}
          </span>
          <button
            type="button"
            className="rw-btn rw-btn-xs"
            onClick={() => onSlipChange(anchorLaunchId, Math.min(12, slipDays + 1))}
            aria-label={`Slip ${anchorCode} later by 1 day`}
          >
            +1d
          </button>
          <button
            type="button"
            className="rw-btn rw-btn-xs rw-btn-crimson"
            data-testid="btn-slip-plus-6d"
            onClick={() => onSlipChange(anchorLaunchId, 6)}
          >
            +6d Slip ({anchorCode})
          </button>
          <button
            type="button"
            className="rw-btn rw-btn-xs"
            data-testid="btn-slip-reset"
            disabled={slipDays === 0}
            onClick={() => onSlipChange(anchorLaunchId, 0)}
          >
            Reset
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={cascadeDependents}
            className={`rw-switch-btn${cascadeDependents ? ' rw-switch-btn-on' : ''}`}
            onClick={() => onToggleCascade(!cascadeDependents)}
          >
            <span className={`rw-dot ${cascadeDependents ? 'rw-dot-cleared' : 'rw-dot-expiring'}`} />
            <span>Cascade wave: {cascadeDependents ? 'On' : 'Off'}</span>
          </button>
        </div>
      </div>

      {/* Crimson Tripwire Alert Callout inside Timeline when snapped */}
      {slipDays !== 0 && newlyBlockedCount > 0 && (
        <div className="rw-tripwire-banner" role="alert" data-testid="timeline-tripwire-alert">
          <div className="rw-stack-sm">
            <div className="rw-tripwire-headline">
              <IconTripwire size={16} />
              <span>
                {formatUsd(newlyExposedUsd)} MEDIA AT RISK · {newlyBlockedCount} LAUNCHES BLOCKED
              </span>
              {hasComputedSwap && (
                <span className="rw-tripwire-swap-pill" data-testid="timeline-swap-proven-pill">
                  B&amp;B Optimal: {computedSwapPairs} ({computedSwapCost}
                  {computedSwapRoi ? ` · ${computedSwapRoi}` : ''} vs{' '}
                  {formatUsd(computedSwapPlan!.bestCarveOutPlan.totalMediaLossUsd)} Carve-Out)
                </span>
              )}
            </div>
            <div className="rw-tripwire-sub">{slipResult?.summary}</div>
          </div>
          {hasComputedSwap ? (
            <button
              type="button"
              className="rw-btn rw-btn-emerald"
              data-testid="timeline-apply-swap-btn"
              disabled={busy || isReplayMode}
              onClick={() => onApplySwap!(computedSwapPlan!)}
            >
              <IconSwap size={15} />
              <span>
                Apply {computedSwapCost} Swap (Save {computedSwapSaved})
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="rw-btn rw-btn-emerald"
              data-testid="timeline-compute-swap-btn"
              disabled={busy}
              onClick={onComputeSwap}
            >
              <IconSwap size={15} />
              <span>Compute Min-Cost Swap</span>
            </button>
          )}
        </div>
      )}

      <div className="rw-panel-body">
        <div className="rw-svg-frame">
          <svg
            ref={svgRef}
            className={`rw-timeline-svg${dragState ? ' rw-timeline-svg-dragging' : ''}`}
            viewBox={`0 0 ${SVG_WIDTH} ${svgHeight}`}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            role="group"
            aria-label="Interactive drag-to-slip campaign launch timeline"
          >
            {/* Vertical Date Grid & Tick Labels */}
            {timelineDomain.tickDates.map((iso) => {
              const x = dateToX(iso);
              const showLabel = x <= SVG_WIDTH - 48;
              return (
                <g key={iso}>
                  <line
                    x1={x}
                    y1={TOP_HEADER - 6}
                    x2={x}
                    y2={svgHeight - 6}
                    className="rw-tl-grid-line"
                  />
                  {showLabel && (
                    <text x={x + 2} y={TOP_HEADER - 11} className="rw-tl-date-label">
                      {formatShortDate(iso)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Vertical Legal Tripwire Guide Line (painted behind bars so bar text stays crisp) */}
            {tripwireX !== null && (
              <line
                x1={tripwireX}
                y1={20}
                x2={tripwireX}
                y2={svgHeight - 6}
                className="rw-tl-tripwire-line"
              />
            )}

            {/* Launch Rows & Draggable Bars */}
            {snapshot.launches.map((launch, index) => {
              const rowY = TOP_HEADER + index * ROW_HEIGHT;
              const ev = clearanceSummary.launchEvaluations[launch.id];
              const delta = slipDeltaMap.get(launch.id);

              const effStart = delta ? delta.afterStartIso : launch.windowStartIso;
              const effEnd = delta ? delta.afterEndIso : launch.windowEndIso;
              const effState: ClearanceState = delta
                ? delta.afterState
                : ev?.clearanceState ?? 'CLEARED';
              const tone = getClearanceTone(effState);

              const baseX1 = dateToX(launch.windowStartIso);
              const baseX2 = Math.max(baseX1 + 24, dateToX(addDaysIso(launch.windowEndIso, 1)));

              const curX1 = dateToX(effStart);
              const curX2 = Math.max(curX1 + 24, dateToX(addDaysIso(effEnd, 1)));
              const barWidth = curX2 - curX1;

              const isSelected = launch.id === selectedLaunchId;
              const code = launch.jiraIssueKey || launch.launchCode;
              const isShifted = effStart !== launch.windowStartIso || effEnd !== launch.windowEndIso;

              const barClass =
                tone === 'blocked'
                  ? 'rw-tl-bar-blocked'
                  : tone === 'expiring'
                    ? 'rw-tl-bar-expiring'
                    : 'rw-tl-bar-cleared';

              return (
                <g key={launch.id}>
                  <rect
                    x="6"
                    y={rowY + 2}
                    width={SVG_WIDTH - 12}
                    height={ROW_HEIGHT - 4}
                    rx="5"
                    className={isSelected ? 'rw-tl-row-bg-selected' : 'rw-tl-row-bg'}
                    onClick={() => onSelectLaunch(launch.id)}
                  />

                  <text
                    x="14"
                    y={rowY + 15}
                    className="rw-svg-title"
                    onClick={() => onSelectLaunch(launch.id)}
                  >
                    {code} · {truncateLabel(launch.name, 26)}
                  </text>
                  <text x="14" y={rowY + 28} className="rw-svg-sub">
                    {formatUsd(launch.mediaBudgetUsd)} · {formatShortDate(effStart)} –{' '}
                    {formatShortDate(effEnd)}
                  </text>

                  {/* Baseline Ghost Bar when slipped */}
                  {isShifted && (
                    <rect
                      x={baseX1}
                      y={rowY + 6}
                      width={baseX2 - baseX1}
                      height={ROW_HEIGHT - 12}
                      rx="4"
                      className="rw-tl-bar-ghost"
                    />
                  )}

                  {/* Draggable & Keyboard-Accessible Flight Bar */}
                  <g
                    onPointerDown={(e) => handlePointerDown(e, launch.id)}
                    role="slider"
                    tabIndex={0}
                    data-testid={`timeline-bar-${code}`}
                    aria-label={`${code} ${launch.name} schedule slip slider`}
                    aria-valuemin={-4}
                    aria-valuemax={12}
                    aria-valuenow={launch.id === anchorLaunchId ? slipDays : 0}
                    aria-valuetext={`${formatShortDate(effStart)} to ${formatShortDate(effEnd)}`}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        const step = e.shiftKey ? 6 : 1;
                        const base = launch.id === anchorLaunchId ? slipDays : 0;
                        onSlipChange(launch.id, Math.min(12, base + step));
                      } else if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        const base = launch.id === anchorLaunchId ? slipDays : 0;
                        onSlipChange(launch.id, Math.max(-4, base - 1));
                      } else if (e.key === '0' || e.key === 'Escape') {
                        e.preventDefault();
                        onSlipChange(launch.id, 0);
                      }
                    }}
                  >
                    <rect
                      x={curX1}
                      y={rowY + 6}
                      width={barWidth}
                      height={ROW_HEIGHT - 12}
                      rx="4"
                      className={barClass}
                    />
                    {barWidth > 62 && (
                      <text x={curX1 + 8} y={rowY + 22} className="rw-tl-bar-text">
                        {code} {isShifted && slipDays > 0 ? `(+${slipDays}d)` : ''}
                      </text>
                    )}
                    <rect
                      x={curX2 - 7}
                      y={rowY + 10}
                      width="4"
                      height={ROW_HEIGHT - 20}
                      rx="2"
                      className="rw-tl-handle"
                    />
                  </g>
                </g>
              );
            })}

            {/* Downstream Cascade Arcs when anchor slips */}
            {slipDays !== 0 &&
              cascadeDependents &&
              snapshot.launches.map((depLaunch, depIdx) => {
                if (!depLaunch.dependsOnLaunchIds.includes(anchorLaunchId)) return null;
                const anchorIdx = snapshot.launches.findIndex((l) => l.id === anchorLaunchId);
                if (anchorIdx < 0) return null;
                const anchorDelta = slipDeltaMap.get(anchorLaunchId);
                const depDelta = slipDeltaMap.get(depLaunch.id);
                const ax = dateToX(anchorDelta ? anchorDelta.afterEndIso : anchorLaunch.windowEndIso);
                const ay = TOP_HEADER + anchorIdx * ROW_HEIGHT + ROW_HEIGHT / 2;
                const dx = dateToX(depDelta ? depDelta.afterStartIso : depLaunch.windowStartIso);
                const dy = TOP_HEADER + depIdx * ROW_HEIGHT + ROW_HEIGHT / 2;
                return (
                  <path
                    key={`casc-${anchorLaunchId}-${depLaunch.id}`}
                    d={`M ${ax} ${ay} C ${ax + 20} ${ay}, ${dx - 20} ${dy}, ${dx} ${dy}`}
                    className="rw-tl-cascade-arc"
                  />
                );
              })}

            {/* Bright Top Legal Tripwire Header Pill (e.g. AUD-12 Expiry: Jan 14) */}
            {tripwireX !== null && (
              <g data-testid="timeline-tripwire-marker">
                <rect
                  x={Math.min(SVG_WIDTH - 178, Math.max(LEFT_LABEL_WIDTH, tripwireX - 84))}
                  y="2"
                  width="172"
                  height="18"
                  rx="4"
                  className="rw-tl-tripwire-pill"
                />
                <text
                  x={Math.min(SVG_WIDTH - 170, Math.max(LEFT_LABEL_WIDTH + 8, tripwireX - 76))}
                  y="14"
                  className="rw-tl-tripwire-text"
                >
                  {timelineDomain.tripwireLabel}
                </text>
              </g>
            )}
          </svg>
        </div>
      </div>
    </section>
  );
}
