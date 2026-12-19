import React, { useEffect, useState } from 'react';
import type { AuditEventRecord } from '../../../../src/domain/rightswindow/types';
import {
  verifyLedgerChainInBrowser,
  type BrowserChainProof,
} from '../utils/cryptoVerify';
import { formatUsd } from '../utils/formatters';
import { IconShieldCheck } from './Icons';

export interface BottomTimeRailProps {
  events: AuditEventRecord[];
  activeReplaySeq: number | null;
  slipDays: number;
  slipExposedMediaUsd: number;
  onSelectReplaySeq: (seq: number | null) => void;
}

export function BottomTimeRail({
  events,
  activeReplaySeq,
  slipDays,
  slipExposedMediaUsd,
  onSelectReplaySeq,
}: BottomTimeRailProps) {
  const [expanded, setExpanded] = useState(false);
  const [chainProof, setChainProof] = useState<BrowserChainProof | null>(null);

  useEffect(() => {
    let active = true;
    verifyLedgerChainInBrowser(events).then((proof) => {
      if (active) setChainProof(proof);
    });
    return () => {
      active = false;
    };
  }, [events]);

  return (
    <footer className="rw-timerail" aria-label="SHA-256 Time-Travel Replay Rail">
      <div className="rw-timerail-bar">
        <div className="rw-timerail-pills" role="group" aria-label="Ledger replay checkpoints">
          <span className="rw-kicker">Time-Travel Ledger:</span>

          {events.map((ev) => {
            const isSelected = activeReplaySeq === ev.sequence;
            return (
              <button
                key={ev.sequence}
                type="button"
                className={`rw-replay-pill${isSelected ? ' rw-replay-pill-active' : ''}`}
                data-testid={`timerail-event-${ev.sequence}`}
                aria-pressed={isSelected}
                onClick={() => onSelectReplaySeq(ev.sequence)}
              >
                <span className="rw-mono">#{ev.sequence}</span>
                <span>
                  {ev.actionType === 'CAMPAIGN_SEEDED'
                    ? 'Seeded'
                    : ev.actionType === 'WORKFLOW_GATE_WIRED'
                      ? 'Gate Wired'
                      : ev.actionType === 'LAUNCH_BOUND'
                        ? 'Jira Bound'
                        : ev.actionType === 'RIDER_AUDITED'
                          ? 'Baseline Proof'
                          : ev.actionType === 'ASSET_SWAPPED'
                            ? 'Swap Applied'
                            : ev.actionType === 'LAUNCH_DATES_UPDATED'
                              ? 'Dates Shifted'
                              : ev.actionType === 'RELEASE_VERIFIED'
                                ? 'Release Signed'
                                : 'Draft Staged'}
                </span>
              </button>
            );
          })}

          <span className="rw-muted">←</span>

          <button
            type="button"
            className={`rw-replay-pill${activeReplaySeq === null ? ' rw-replay-pill-active' : ''}`}
            data-testid="timerail-now-btn"
            aria-pressed={activeReplaySeq === null}
            onClick={() => onSelectReplaySeq(null)}
          >
            <span>LIVE NOW (Rev #{events[events.length - 1]?.snapshotRevision ?? 4})</span>
          </button>

          {slipDays !== 0 && (
            <>
              <span className="rw-muted">→</span>
              <span className="rw-replay-pill rw-replay-pill-delta" data-testid="timerail-slip-pill">
                Slip {slipDays > 0 ? `+${slipDays}d` : `${slipDays}d`} Delta (
                {slipExposedMediaUsd > 0 ? `${formatUsd(slipExposedMediaUsd)} at risk` : 'Cleared'})
              </span>
            </>
          )}
        </div>

        <div className="rw-row-wrap">
          {chainProof && (
            <span
              className={`rw-badge ${chainProof.valid ? 'rw-badge-cleared' : 'rw-badge-blocked'}`}
              data-testid="timerail-chain-badge"
            >
              <IconShieldCheck size={12} />
              <span>
                {chainProof.valid
                  ? `SHA-256 Chain OK (${chainProof.checkedCount})`
                  : 'Chain Mismatch'}
              </span>
            </span>
          )}
          <button
            type="button"
            className="rw-timerail-expand-btn"
            data-testid="timerail-toggle-drawer"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            <span>{expanded ? '▼ Hide Hash Chain' : '▲ Inspect SHA-256 Chain'}</span>
          </button>
        </div>
      </div>

      {expanded && (
        <div className="rw-timerail-drawer" data-testid="timerail-drawer">
          <div className="rw-row-between">
            <strong>Browser Web Crypto Hash-Chain Verification</strong>
            <span className="rw-mono rw-secondary">{chainProof?.detail}</span>
          </div>
          <div className="rw-table-wrap">
            <table className="rw-table">
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Action</th>
                  <th>Summary</th>
                  <th>Previous Hash</th>
                  <th>Event SHA-256 Hash</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.sequence}>
                    <td className="rw-mono">#{ev.sequence}</td>
                    <td className="rw-mono">{ev.actionType}</td>
                    <td>{ev.summary}</td>
                    <td className="rw-mono">{ev.previousHash.slice(0, 16)}...</td>
                    <td className="rw-mono">{ev.eventHash.slice(0, 24)}...</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </footer>
  );
}
