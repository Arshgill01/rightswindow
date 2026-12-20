import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AuditEventRecord,
  CampaignLaunch,
  Id,
  MinCostSwapPlan,
  RevocationSimulationResult,
  RightsRiderAmendment,
  RightsRiderAuditResult,
  SlipSimulationResult,
} from '../../../../src/domain/rightswindow/types';
import type {
  BootstrapResponse,
  CampaignViewPayload,
} from '../../../../src/handlers/resolverContract';
import {
  callResolver,
  consumeStudioHandoff,
  createCommandId,
  launchRovoOfficer,
  type StudioLens,
  type ThemeMode,
} from '../bridge';
import { addDaysIso, formatClearanceShort, formatShortDate, formatUsd, formatUsdExact } from '../utils/formatters';
import {
  buildDefaultRiderAmendments,
  DEFAULT_AGENCY_RIDER_EMAIL,
} from '../utils/riderDefaults';
import { BottomTimeRail } from '../components/BottomTimeRail';
import { EvidenceSheet } from '../components/EvidenceSheet';
import {
  IconBrandGrid,
  IconMcpPlug,
  IconShieldCheck,
  IconSparkRovo,
  IconSwap,
  IconTheme,
  IconTripwire,
} from '../components/Icons';
import { LaunchTimelineSvg } from '../components/LaunchTimelineSvg';
import { LedgerAssetsPanel } from '../components/LedgerAssetsPanel';
import { RiderAuditPanel } from '../components/RiderAuditPanel';
import { RightsMatrix4D } from '../components/RightsMatrix4D';

export interface RightsStudioProps {
  bootstrap: BootstrapResponse;
  projectKeyScope?: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onRefreshBootstrap: (campaignId?: Id) => Promise<void>;
  onOpenSeedModal?: () => void;
  onOpenMcpModal?: () => void;
}

function pickGermanyAnchor(launches: CampaignLaunch[]): CampaignLaunch {
  return (
    launches.find(
      (l) =>
        l.launchCode === 'MKT-104' ||
        l.jiraIssueKey === 'MKT-104' ||
        l.territories.includes('DACH'),
    ) ?? launches[0]
  );
}

function pickApacLaunch(launches: CampaignLaunch[]): CampaignLaunch {
  return (
    launches.find(
      (l) =>
        l.launchCode === 'MKT-102' ||
        l.jiraIssueKey === 'MKT-102' ||
        l.territories.includes('APAC'),
    ) ?? launches[Math.min(1, launches.length - 1)]
  );
}

export function RightsStudio({
  bootstrap,
  projectKeyScope,
  theme,
  onToggleTheme,
  onRefreshBootstrap,
  onOpenSeedModal,
  onOpenMcpModal,
}: RightsStudioProps) {
  const [liveView, setLiveView] = useState<CampaignViewPayload | null>(
    bootstrap.activeCampaign ?? null,
  );
  const [replayView, setReplayView] = useState<{
    sequence: number;
    summary: string;
    payload: CampaignViewPayload;
  } | null>(null);

  const activeView = replayView ? replayView.payload : liveView;

  const [events, setEvents] = useState<AuditEventRecord[]>([]);
  const [chainValid, setChainValid] = useState(true);

  const [lens, setLens] = useState<StudioLens>('matrix');
  const [activeBeat, setActiveBeat] = useState<1 | 2 | 3 | 4 | null>(null);
  const [storyDismissed, setStoryDismissed] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [rovoDrawerPrompt, setRovoDrawerPrompt] = useState<string | null>(null);

  const [selectedLaunchId, setSelectedLaunchId] = useState<Id>(() => {
    const launches = bootstrap.activeCampaign?.snapshot.launches ?? [];
    return pickGermanyAnchor(launches)?.id ?? '';
  });
  const [selectedAssetId, setSelectedAssetId] = useState<Id | null>(null);

  const [anchorLaunchId, setAnchorLaunchId] = useState<Id>(() => {
    const launches = bootstrap.activeCampaign?.snapshot.launches ?? [];
    return pickGermanyAnchor(launches)?.id ?? '';
  });
  const [slipDays, setSlipDays] = useState(0);
  const [cascadeDependents, setCascadeDependents] = useState(true);
  const [slipResult, setSlipResult] = useState<SlipSimulationResult | null>(null);
  const [swapPlan, setSwapPlan] = useState<MinCostSwapPlan | null>(null);
  const [roiBannerText, setRoiBannerText] = useState<string | null>(null);

  const [riderAuditResult, setRiderAuditResult] = useState<RightsRiderAuditResult | null>(null);
  const [revocationResult, setRevocationResult] = useState<RevocationSimulationResult | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if (bootstrap.activeCampaign) {
      setLiveView(bootstrap.activeCampaign);
      const launches = bootstrap.activeCampaign.snapshot.launches;
      if (!launches.some((l) => l.id === selectedLaunchId)) {
        const def = pickGermanyAnchor(launches);
        if (def) {
          setSelectedLaunchId(def.id);
          setAnchorLaunchId(def.id);
        }
      }
    }
  }, [bootstrap.activeCampaign]);

  const loadLedger = useCallback(async (campaignId: Id) => {
    try {
      const ledger = await callResolver('getAuditLedger', { campaignId });
      setEvents(ledger.events);
      setChainValid(ledger.verification.valid);
    } catch {
      // Keep existing events on transient error
    }
  }, []);

  useEffect(() => {
    if (liveView?.snapshot.campaignId) {
      loadLedger(liveView.snapshot.campaignId);
    }
  }, [liveView?.snapshot.campaignId, liveView?.snapshot.revision, loadLedger]);

  const runSlipSimulation = useCallback(
    async (campaignId: Id, targetAnchorId: Id, nextDays: number, cascade: boolean) => {
      setAnchorLaunchId(targetAnchorId);
      setSlipDays(nextDays);
      setSwapPlan(null);
      setRoiBannerText(null);
      if (nextDays === 0) {
        setSlipResult(null);
        return null;
      }
      setBusyAction('simulate-slip');
      try {
        const res = await callResolver('simulateDateSlip', {
          campaignId,
          launchId: targetAnchorId,
          slipDays: nextDays,
          cascadeDependents: cascade,
          includeSwapPreview: true,
        });
        setSlipResult(res);
        return res;
      } finally {
        setBusyAction(null);
      }
    },
    [],
  );

  // Consume cross-surface handoff (from Cmd+K modals, IssuePanel, IssueContext, or Gadget)
  useEffect(() => {
    if (!liveView) return;
    const handoff = consumeStudioHandoff();
    if (!handoff) return;

    if (handoff.lens) {
      setLens(handoff.lens);
    }
    if (handoff.launchId) {
      const found = liveView.snapshot.launches.find(
        (l) =>
          l.id === handoff.launchId ||
          l.launchCode === handoff.launchId ||
          l.jiraIssueKey === handoff.launchId,
      );
      if (found) {
        setSelectedLaunchId(found.id);
        setAnchorLaunchId(found.id);
        if (handoff.slipDays && handoff.slipDays !== 0) {
          runSlipSimulation(liveView.snapshot.campaignId, found.id, handoff.slipDays, true);
        }
      }
    } else if (handoff.slipDays && handoff.slipDays !== 0) {
      const anchor = pickGermanyAnchor(liveView.snapshot.launches);
      if (anchor) {
        runSlipSimulation(liveView.snapshot.campaignId, anchor.id, handoff.slipDays, true);
      }
    }
  }, [liveView?.snapshot.campaignId, runSlipSimulation]);

  const handleCampaignSwitch = async (nextCampaignId: Id) => {
    setBusyAction('switch-campaign');
    setReplayView(null);
    setSlipDays(0);
    setSlipResult(null);
    setSwapPlan(null);
    setRiderAuditResult(null);
    setRevocationResult(null);
    setRoiBannerText(null);
    setActiveBeat(null);
    try {
      const nextState = await callResolver('getCampaignState', { campaignId: nextCampaignId });
      setLiveView(nextState);
      const anchor = pickGermanyAnchor(nextState.snapshot.launches);
      if (anchor) {
        setSelectedLaunchId(anchor.id);
        setAnchorLaunchId(anchor.id);
      }
      await loadLedger(nextCampaignId);
    } finally {
      setBusyAction(null);
    }
  };

  const handleComputeSwap = async (overrideSlip?: { launchId: Id; slipDays: number }) => {
    if (!activeView) return;
    setBusyAction('compute-swap');
    try {
      const effSlipDays = overrideSlip ? overrideSlip.slipDays : slipDays;
      const effAnchorId = overrideSlip ? overrideSlip.launchId : anchorLaunchId;
      const targetIds =
        effSlipDays !== 0 && slipResult && slipResult.newlyBlockedLaunchIds.length > 0
          ? slipResult.newlyBlockedLaunchIds
          : !activeView.clearanceSummary.launchEvaluations[selectedLaunchId]?.isCleared
            ? [selectedLaunchId]
            : undefined;

      const plan = await callResolver('computeMinCostSwap', {
        campaignId: activeView.snapshot.campaignId,
        targetLaunchIds: targetIds,
        slipOverlay:
          effSlipDays !== 0
            ? {
                launchId: effAnchorId,
                slipDays: effSlipDays,
                cascadeDependents,
              }
            : undefined,
        allowCarveOut: true,
      });
      setSwapPlan(plan);
      setActiveBeat((prev) => (prev === 1 ? 2 : prev));
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplySwap = async (plan: MinCostSwapPlan) => {
    if (!liveView || plan.bestSwapPlan.swaps.length === 0) return;
    setBusyAction('apply-swap');
    try {
      let currentView = liveView;

      // If a counterfactual schedule slip is active, commit the schedule shift first so all 4 EMEA launches clear on the new dates
      if (slipDays !== 0) {
        const anchor = currentView.snapshot.launches.find((l) => l.id === anchorLaunchId);
        if (anchor) {
          currentView = await callResolver('updateLaunchDates', {
            campaignId: currentView.snapshot.campaignId,
            launchId: anchor.id,
            windowStartIso: addDaysIso(anchor.windowStartIso, slipDays),
            windowEndIso: addDaysIso(anchor.windowEndIso, slipDays),
            cascadeDependents,
            syncJiraDueDate: true,
            expectedStamp: currentView.snapshot.stamp,
            commandId: createCommandId('slip-commit'),
          });
        }
      }

      const updated = await callResolver('applyAssetSwap', {
        campaignId: currentView.snapshot.campaignId,
        swaps: plan.bestSwapPlan.swaps.map((s) => ({
          fromAssetId: s.fromAssetId,
          toAssetId: s.toAssetId,
          deliverableIds: s.affectedDeliverableIds,
        })),
        rationale: plan.comparisonSummary,
        expectedStamp: currentView.snapshot.stamp,
        commandId: createCommandId('apply-swap'),
      });

      setLiveView(updated);
      setReplayView(null);
      setSlipDays(0);
      setSlipResult(null);
      setSwapPlan(null);
      setActiveBeat(null);

      const costStr = formatUsdExact(plan.bestSwapPlan.totalSwapCostUsd);
      const savedStr = formatUsd(plan.bestSwapPlan.mediaProtectedUsd);
      const roiStr = plan.bestSwapPlan.roiMultiple
        ? ` · ${plan.bestSwapPlan.roiMultiple.toLocaleString('en-US')}× ROI`
        : '';
      const swapNames = plan.bestSwapPlan.swaps
        .map((s) => `${s.fromAssetCode} → ${s.toAssetCode}`)
        .join(', ');
      setRoiBannerText(
        `${costStr} Swap Saves ${savedStr}${roiStr} — Applied ${swapNames} and restored ${plan.bestSwapPlan.restoredLaunchIds.length} regional launch${plan.bestSwapPlan.restoredLaunchIds.length === 1 ? '' : 'es'} to Emerald Cleared.`,
      );
      await loadLedger(updated.snapshot.campaignId);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRecordRelease = async (assetId: string, releaseRef: string, signerName: string) => {
    if (!liveView) return;
    setBusyAction('verify-release');
    try {
      const updated = await callResolver('recordReleaseVerification', {
        campaignId: liveView.snapshot.campaignId,
        assetId,
        releaseReference: releaseRef,
        signerName,
        signedAtIso: new Date().toISOString(),
        notes: 'Countersigned talent release verified in RightsWindow Studio.',
        expectedStamp: liveView.snapshot.stamp,
        commandId: createCommandId('verify-rel'),
      });
      setLiveView(updated);
      // Re-run swap calculation if launch still has an exclusivity block (e.g. MKT-102 LOGO-07 -> LOGO-11 $0)
      const nextPlan = await callResolver('computeMinCostSwap', {
        campaignId: updated.snapshot.campaignId,
        targetLaunchIds: [selectedLaunchId],
        allowCarveOut: true,
      });
      setSwapPlan(nextPlan);
      await loadLedger(updated.snapshot.campaignId);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunRiderAudit = async (
    riderSourceText: string,
    amendments: RightsRiderAmendment[],
    launchId: Id,
  ) => {
    if (!activeView) return;
    setBusyAction('audit-rider');
    try {
      const res = await callResolver('auditRightsRider', {
        campaignId: activeView.snapshot.campaignId,
        riderSourceText,
        amendments,
        launchKeyOrId: launchId,
        computeRemediation: true,
      });
      setRiderAuditResult(res);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStageRiderDraft = async (audit: RightsRiderAuditResult) => {
    if (!liveView) return;
    setBusyAction('stage-draft');
    try {
      const swaps = audit.recommendedSwapPlan?.bestSwapPlan.swaps ?? [];
      await callResolver('stageRemediationDraft', {
        campaignId: liveView.snapshot.campaignId,
        remediationType: swaps.length > 0 ? 'ASSET_SWAP' : 'TERRITORY_CARVE_OUT',
        rationale: audit.summary,
        swaps,
        carveOuts: audit.recommendedSwapPlan?.bestCarveOutPlan.slices ?? [],
        targetLaunchIds:
          audit.newlyBlockedLaunchIds.length > 0 ? audit.newlyBlockedLaunchIds : undefined,
        issueKey: audit.launchKeyOrId,
        expectedStamp: liveView.snapshot.stamp,
        commandId: createCommandId('stage-draft'),
      });
      const refreshed = await callResolver('getCampaignState', {
        campaignId: liveView.snapshot.campaignId,
      });
      setLiveView(refreshed);
      await loadLedger(refreshed.snapshot.campaignId);
      setLens('ledger');
      setActiveBeat(null);
      setStatusMessage('Staged verified remediation draft into Ledger & Assets for human sign-off.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveDraft = async (draftId: Id, action: 'APPLY' | 'DISMISS') => {
    if (!liveView) return;
    setBusyAction('resolve-draft');
    try {
      const updated = await callResolver('applyStagedDraft', {
        campaignId: liveView.snapshot.campaignId,
        draftId,
        action,
        expectedStamp: liveView.snapshot.stamp,
        commandId: createCommandId('resolve-draft'),
      });
      setLiveView(updated);
      await loadLedger(updated.snapshot.campaignId);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateRevocation = async (assetId: Id) => {
    if (!activeView) return;
    setBusyAction('sim-revoke');
    try {
      const res = await callResolver('simulateRevocation', {
        campaignId: activeView.snapshot.campaignId,
        assetId,
        revokeEntireAsset: true,
        includeSwapPreview: true,
      });
      setRevocationResult(res);
      setLens('ledger');
      setActiveBeat(null);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSelectReplaySeq = async (seq: number | null) => {
    if (!liveView) return;
    if (seq === null) {
      setReplayView(null);
      return;
    }
    setActiveBeat(null);
    setBusyAction('replay');
    try {
      const frame = await callResolver('getReplayFrame', {
        campaignId: liveView.snapshot.campaignId,
        sequence: seq,
      });
      setReplayView({
        sequence: frame.sequence,
        summary: frame.event.summary,
        payload: {
          snapshot: frame.snapshot,
          clearanceSummary: frame.clearanceSummary,
          liveJiraIssues: frame.liveJiraIssues,
          stagedDrafts: frame.stagedDrafts,
          headEventHash: frame.headEventHash,
          eventCount: frame.eventCount,
          activeDriftAlerts: frame.activeDriftAlerts,
          failedOutboxCount: 0,
          evaluatedAtIso: frame.clearanceSummary.evaluatedAtIso,
        },
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetDemoSite = async () => {
    if (!liveView) return;
    setMoreOpen(false);
    setBusyAction('reset-demo');
    try {
      const resetRes = await callResolver('resetDemoSite', {
        campaignId: liveView.snapshot.campaignId,
      });
      setSlipDays(0);
      setSlipResult(null);
      setSwapPlan(null);
      setRiderAuditResult(null);
      setRoiBannerText(null);
      setReplayView(null);
      setActiveBeat(null);
      await onRefreshBootstrap();
      const deletedCount = resetRes?.deletedIssueKeys?.length ?? 0;
      const deletedPreview = deletedCount
        ? `Deleted ${deletedCount} example issue(s): ${resetRes.deletedIssueKeys.join(', ')}.`
        : 'Demo campaign reset to clean baseline snapshot.';
      setStatusMessage(deletedPreview);
    } finally {
      setBusyAction(null);
    }
  };

  // 4-Beat Guided Judge Strip Handlers
  const triggerBeat1SlipGermany = async () => {
    if (!liveView) return;
    setReplayView(null);
    setLens('matrix');
    setActiveBeat(1);
    const germany = pickGermanyAnchor(liveView.snapshot.launches);
    setSelectedLaunchId(germany.id);
    await runSlipSimulation(liveView.snapshot.campaignId, germany.id, 6, true);
  };

  const triggerBeat2ComputeSwap = async () => {
    if (!liveView) return;
    setReplayView(null);
    setLens('matrix');
    setActiveBeat(2);
    const germany = pickGermanyAnchor(liveView.snapshot.launches);
    setSelectedLaunchId(germany.id);
    if (slipDays === 0) {
      const sim = await runSlipSimulation(liveView.snapshot.campaignId, germany.id, 6, true);
      if (sim?.recommendedSwapPlan) {
        setSwapPlan(sim.recommendedSwapPlan);
      } else {
        await handleComputeSwap({ launchId: germany.id, slipDays: 6 });
      }
    } else {
      await handleComputeSwap({ launchId: anchorLaunchId, slipDays });
    }
  };

  const triggerBeat3InspectApac = async () => {
    if (!liveView) return;
    setReplayView(null);
    setLens('matrix');
    setActiveBeat(3);
    setSlipDays(0);
    setSlipResult(null);
    setRoiBannerText(null);
    const apac = pickApacLaunch(liveView.snapshot.launches);
    setSelectedLaunchId(apac.id);
    setBusyAction('apac-swap');
    try {
      const plan = await callResolver('computeMinCostSwap', {
        campaignId: liveView.snapshot.campaignId,
        targetLaunchIds: [apac.id],
        allowCarveOut: true,
      });
      setSwapPlan(plan);
      setActiveBeat((prev) => (prev === 1 ? 2 : prev));
    } finally {
      setBusyAction(null);
    }
  };

  const triggerBeat4AuditRider = async () => {
    if (!liveView) return;
    setReplayView(null);
    setActiveBeat(4);
    const germany = pickGermanyAnchor(liveView.snapshot.launches);
    setSelectedLaunchId(germany.id);
    setLens('rider');
    const riderText = germany.seededAgencyRiderText || DEFAULT_AGENCY_RIDER_EMAIL;
    const amendments = buildDefaultRiderAmendments(liveView.snapshot);
    await handleRunRiderAudit(riderText, amendments, germany.id);
  };

  const handleAskRovo = async () => {
    const sel = activeView?.snapshot.launches.find((l) => l.id === selectedLaunchId);
    const code = sel?.jiraIssueKey || sel?.launchCode || 'MKT-104';
    const prompt = `Simulate slipping ${code} by +6 days, audit its agency amendment rider, and compute the exact minimum-cost pre-cleared replacement asset swap.`;
    const outcome = await launchRovoOfficer(prompt);
    if (outcome === 'fallback_drawer') {
      setRovoDrawerPrompt(prompt);
    }
  };

  if (!activeView) {
    return (
      <div className="rw-app-shell">
        <header className="rw-topbar">
          <div className="rw-topbar-left">
            <span className="rw-brand">
              <span className="rw-brand-mark">
                <IconBrandGrid size={14} />
              </span>
              <span>RightsWindow</span>
            </span>
          </div>
          <div className="rw-topbar-right">
            <button
              type="button"
              className="rw-rail-btn"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
            >
              <IconTheme size={14} />
              <span>{theme === 'dark' ? 'Light Mode' : 'Dark Mode'}</span>
            </button>
          </div>
        </header>
        <main className="rw-surface-container">
          <div className="rw-panel">
            <div className="rw-panel-body rw-stack-md">
              <h2>No Active RightsWindow Campaign Seeded</h2>
              <p className="rw-secondary">
                Seed the Q1 Global Product Launch ($4.8M across 6 regional Jira tickets) to begin
                4D territory, channel, expiry, and exclusivity verification.
              </p>
              {onOpenSeedModal && (
                <div>
                  <button
                    type="button"
                    className="rw-btn rw-btn-primary"
                    onClick={onOpenSeedModal}
                  >
                    Seed Demo Campaign
                  </button>
                </div>
              )}
            </div>
          </div>
        </main>
      </div>
    );
  }

  const { snapshot, clearanceSummary } = activeView;
  const selectedLaunch =
    snapshot.launches.find((l) => l.id === selectedLaunchId) ?? snapshot.launches[0];
  const selectedEvaluation =
    clearanceSummary.launchEvaluations[selectedLaunch.id] ??
    Object.values(clearanceSummary.launchEvaluations)[0];

  const selectedRiderDelta =
    lens === 'rider' && riderAuditResult
      ? riderAuditResult.launchDeltas.find((d) => d.launchId === selectedLaunch.id) ?? null
      : null;
  const riderPreviewNote =
    selectedRiderDelta && selectedRiderDelta.newlyBlocked
      ? `Counterfactual rider preview breaks ${selectedLaunch.jiraIssueKey || selectedLaunch.launchCode} (${formatClearanceShort(selectedRiderDelta.afterState)} · ${formatUsd(selectedRiderDelta.mediaBudgetUsd)} exposed) if accepted without swap.`
      : null;

  // Top Command Rail Readiness Pill logic (total campaign risk including pre-existing + slip blocks)
  const hasSlipTripwire = Boolean(slipDays !== 0 && (slipResult?.newlyBlockedLaunchIds.length ?? 0) > 0);
  const topRiskUsd = hasSlipTripwire
    ? slipResult!.totalMediaAtRiskUsd
    : clearanceSummary.mediaAtRiskUsd;
  const topBlockedCount = hasSlipTripwire
    ? slipResult!.newlyBlockedLaunchIds.length + slipResult!.alreadyBlockedLaunchIds.length
    : clearanceSummary.blockedLaunchCount;

  return (
    <div className="rw-app-shell" data-testid="rightswindow-studio">
      {/* 48px Top Command Rail */}
      <header className="rw-topbar">
        <div className="rw-topbar-left">
          <span className="rw-brand">
            <span className="rw-brand-mark">
              <IconBrandGrid size={14} />
            </span>
            <span>RightsWindow</span>
          </span>

          {projectKeyScope && (
            <span className="rw-project-tag" data-testid="project-scope-tag">
              Project: {projectKeyScope}
            </span>
          )}

          <select
            className="rw-campaign-select"
            aria-label="Select campaign"
            data-testid="campaign-picker"
            value={snapshot.campaignId}
            onChange={(e) => handleCampaignSwitch(e.target.value)}
          >
            {bootstrap.campaigns.map((c) => (
              <option key={c.campaignId} value={c.campaignId}>
                {c.name} ({formatUsd(c.totalMediaBudgetUsd)})
              </option>
            ))}
          </select>
        </div>

        {/* 4 Crisp Studio Lenses */}
        <div className="rw-topbar-center">
          <div className="rw-lens-tabs" role="tablist" aria-label="RightsWindow Studio views">
            {(
              [
                ['matrix', 'Rights Matrix'],
                ['slip', 'Slip Simulator'],
                ['rider', 'Rider Audit'],
                ['ledger', 'Ledger & Assets'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={lens === key}
                data-testid={`lens-tab-${key}`}
                className={`rw-lens-tab${lens === key ? ' rw-lens-tab-active' : ''}`}
                onClick={() => {
                  setLens(key);
                  setActiveBeat(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Live Readiness Pill + Ask Rovo + Theme + More */}
        <div className="rw-topbar-right">
          {topBlockedCount > 0 ? (
            <span className="rw-rail-pill rw-rail-pill-blocked" data-testid="topbar-risk-pill">
              <IconTripwire size={13} />
              <span>
                {formatUsd(topRiskUsd)} at risk · {topBlockedCount} blocked
              </span>
            </span>
          ) : clearanceSummary.expiringSoonLaunchCount > 0 ? (
            <span className="rw-rail-pill rw-rail-pill-expiring" data-testid="topbar-risk-pill">
              <span>
                Cleared · {clearanceSummary.expiringSoonLaunchCount} tight window
              </span>
            </span>
          ) : (
            <span className="rw-rail-pill rw-rail-pill-cleared" data-testid="topbar-risk-pill">
              <IconShieldCheck size={13} />
              <span>Cleared · {formatUsd(clearanceSummary.totalMediaBudgetUsd)} protected</span>
            </span>
          )}

          <button
            type="button"
            className="rw-rail-btn rw-rail-btn-rovo"
            data-testid="btn-ask-rovo"
            onClick={handleAskRovo}
          >
            <IconSparkRovo size={13} />
            <span>Ask Rovo</span>
          </button>

          {onOpenMcpModal && (
            <button
              type="button"
              className="rw-rail-btn rw-rail-btn-mcp"
              data-testid="btn-topbar-mcp"
              onClick={onOpenMcpModal}
            >
              <IconMcpPlug size={13} />
              <span>MCP</span>
            </button>
          )}

          <button
            type="button"
            className="rw-rail-btn"
            data-testid="btn-toggle-theme"
            onClick={onToggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            <IconTheme size={13} />
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>

          <div className="rw-dropdown-anchor">
            <button
              type="button"
              className="rw-rail-btn"
              data-testid="btn-more-menu"
              aria-expanded={moreOpen}
              aria-haspopup="menu"
              onClick={() => setMoreOpen((prev) => !prev)}
            >
              <span>More ▼</span>
            </button>

            {moreOpen && (
              <div
                className="rw-dropdown-menu"
                role="menu"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setMoreOpen(false);
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="rw-dropdown-item"
                  data-testid="menu-seed-campaign"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenSeedModal?.();
                  }}
                >
                  <span>Seed / Switch Campaign</span>
                  <span className="rw-mono">Preset</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="rw-dropdown-item"
                  data-testid="menu-mcp-connect"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenMcpModal?.();
                  }}
                >
                  <span>MCP Connect Console</span>
                  <span className="rw-mono">rovo:mcp</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="rw-dropdown-item rw-dropdown-item-danger"
                  data-testid="menu-reset-demo"
                  onClick={handleResetDemoSite}
                >
                  <span>Reset Demo Site</span>
                  <span className="rw-mono">&lt;4s</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Dismissible 1-Line Campaign Story Banner */}
      {!storyDismissed && (
        <div className="rw-story-banner" data-testid="campaign-story-banner">
          <div className="rw-story-text">
            <span className="rw-story-kicker">Editorial Brief:</span>
            <span>
              <strong>{snapshot.name}</strong> ({formatUsd(clearanceSummary.totalMediaBudgetUsd)} ·{' '}
              {snapshot.launches.length} regional Jira tickets) — EMEA Paid Social shares{' '}
              <code>AUD-12</code> (expires Jan 14); APAC{' '}
              <code>
                {(() => {
                  const apac = pickApacLaunch(snapshot.launches);
                  return apac?.jiraIssueKey || apac?.launchCode || 'MKT-102';
                })()}
              </code>{' '}
              is held fail-closed on unsigned <code>VO-04</code> &amp; Automotive exclusivity.
              {snapshot.workflowGateWiring?.mode ? (
                <>
                  {' '}
                  ·{' '}
                  <strong>
                    {snapshot.workflowGateWiring.mode === 'AUTO_WIRED'
                      ? `Gate active (${snapshot.workflowGateWiring.transitionName || 'Launch/Done'})`
                      : 'Drift-alarm fallback'}
                  </strong>
                </>
              ) : null}
            </span>
          </div>
          <button
            type="button"
            className="rw-dismiss-btn"
            aria-label="Dismiss campaign story banner"
            onClick={() => setStoryDismissed(true)}
          >
            Dismiss ×
          </button>
        </div>
      )}

      {/* 4-Beat Guided Judge Strip */}
      <nav className="rw-beat-strip" aria-label="4-Beat Guided Judge Walkthrough">
        <button
          type="button"
          className={`rw-beat-btn${activeBeat === 1 ? ' rw-beat-btn-active' : ''}`}
          data-testid="beat-1-slip-germany"
          onClick={triggerBeat1SlipGermany}
        >
          <span className="rw-beat-step">1</span>
          <span className="rw-beat-label">Drag Germany +6d ($1.4M Tripwire)</span>
        </button>

        <button
          type="button"
          className={`rw-beat-btn${activeBeat === 2 ? ' rw-beat-btn-active' : ''}`}
          data-testid="beat-2-compute-swap"
          onClick={triggerBeat2ComputeSwap}
        >
          <span className="rw-beat-step">2</span>
          <span className="rw-beat-label">Compute $1,200 Swap (Save $1.4M)</span>
        </button>

        <button
          type="button"
          className={`rw-beat-btn${activeBeat === 3 ? ' rw-beat-btn-active' : ''}`}
          data-testid="beat-3-unblock-apac"
          onClick={triggerBeat3InspectApac}
        >
          <span className="rw-beat-step">3</span>
          <span className="rw-beat-label">Unblock APAC (VO-04 + Exclusivity)</span>
        </button>

        <button
          type="button"
          className={`rw-beat-btn${activeBeat === 4 ? ' rw-beat-btn-active' : ''}`}
          data-testid="beat-4-rider-audit"
          onClick={triggerBeat4AuditRider}
        >
          <span className="rw-beat-step">4</span>
          <span className="rw-beat-label">Red-Team Agency Rider Email</span>
        </button>
      </nav>

      {/* Historical Time-Travel Replay Mode Banner */}
      {replayView && (
        <div className="rw-replay-banner" role="status" data-testid="replay-mode-banner">
          <div>
            <strong>Time-Travel Replay · Ledger Event #{replayView.sequence}</strong> (Snapshot Rev #
            {replayView.payload.snapshot.revision}): {replayView.summary}
          </div>
          <button
            type="button"
            className="rw-btn rw-btn-xs rw-btn-primary"
            onClick={() => setReplayView(null)}
          >
            Return to Live Head
          </button>
        </div>
      )}

      {/* Emerald Swap Applied ROI Celebration Banner */}
      {roiBannerText && (
        <div className="rw-roi-banner" role="status" data-testid="swap-applied-roi-banner">
          <div className="rw-row-wrap">
            <IconShieldCheck size={16} />
            <span>{roiBannerText}</span>
          </div>
          <button
            type="button"
            className="rw-btn rw-btn-xs"
            onClick={() => setRoiBannerText(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Transient Status Notification */}
      {statusMessage && (
        <div className="rw-story-banner" role="status">
          <span>{statusMessage}</span>
          <button
            type="button"
            className="rw-dismiss-btn"
            onClick={() => setStatusMessage(null)}
          >
            Dismiss ×
          </button>
        </div>
      )}

      {/* Standalone Rovo Prompt Drawer when outside Jira host */}
      {rovoDrawerPrompt && (
        <div className="rw-story-banner" role="region" aria-label="RightsWindow Campaign Advisor Prompt">
          <div className="rw-story-text">
            <strong>RightsWindow Campaign Advisor Prompt Ready:</strong>
            <code className="rw-mono">{rovoDrawerPrompt}</code>
          </div>
          <div className="rw-row-wrap">
            <button
              type="button"
              className="rw-btn rw-btn-xs rw-btn-primary"
              onClick={() => {
                navigator.clipboard?.writeText(rovoDrawerPrompt).catch(() => {});
                setRovoDrawerPrompt(null);
                setStatusMessage('Copied RightsWindow Campaign Advisor prompt to clipboard.');
              }}
            >
              Copy Prompt
            </button>
            <button
              type="button"
              className="rw-dismiss-btn"
              onClick={() => setRovoDrawerPrompt(null)}
            >
              Close ×
            </button>
          </div>
        </div>
      )}

      {/* Main Split Workspace: ~68% Center Stage + Right Evidence Sheet */}
      <main className="rw-studio-main">
        <div className="rw-stage-col">
          {lens === 'matrix' && (
            <>
              <LaunchTimelineSvg
                snapshot={snapshot}
                clearanceSummary={clearanceSummary}
                selectedLaunchId={selectedLaunch.id}
                anchorLaunchId={anchorLaunchId}
                slipDays={slipDays}
                cascadeDependents={cascadeDependents}
                slipResult={slipResult}
                computedSwapPlan={swapPlan}
                busy={Boolean(busyAction)}
                isReplayMode={Boolean(replayView)}
                onSelectLaunch={(lid) => setSelectedLaunchId(lid)}
                onSlipChange={(lid, nextDays) =>
                  runSlipSimulation(snapshot.campaignId, lid, nextDays, cascadeDependents)
                }
                onToggleCascade={(nextCascade) => {
                  setCascadeDependents(nextCascade);
                  if (slipDays !== 0) {
                    runSlipSimulation(snapshot.campaignId, anchorLaunchId, slipDays, nextCascade);
                  }
                }}
                onComputeSwap={() => handleComputeSwap()}
                onApplySwap={handleApplySwap}
              />

              <RightsMatrix4D
                snapshot={snapshot}
                clearanceSummary={clearanceSummary}
                selectedLaunchId={selectedLaunch.id}
                selectedAssetId={selectedAssetId}
                slipResult={slipResult}
                onSelectLaunch={(lid) => setSelectedLaunchId(lid)}
                onSelectAsset={(aid) => setSelectedAssetId(aid)}
                onSimulateRevokeAsset={handleSimulateRevocation}
              />
            </>
          )}

          {lens === 'slip' && (
            <div className="rw-stack-md" data-testid="slip-simulator-lens">
              <LaunchTimelineSvg
                snapshot={snapshot}
                clearanceSummary={clearanceSummary}
                selectedLaunchId={selectedLaunch.id}
                anchorLaunchId={anchorLaunchId}
                slipDays={slipDays}
                cascadeDependents={cascadeDependents}
                slipResult={slipResult}
                computedSwapPlan={swapPlan}
                busy={Boolean(busyAction)}
                isReplayMode={Boolean(replayView)}
                onSelectLaunch={(lid) => setSelectedLaunchId(lid)}
                onSlipChange={(lid, nextDays) =>
                  runSlipSimulation(snapshot.campaignId, lid, nextDays, cascadeDependents)
                }
                onToggleCascade={(nextCascade) => {
                  setCascadeDependents(nextCascade);
                  if (slipDays !== 0) {
                    runSlipSimulation(snapshot.campaignId, anchorLaunchId, slipDays, nextCascade);
                  }
                }}
                onComputeSwap={() => handleComputeSwap()}
                onApplySwap={handleApplySwap}
              />

              <section className="rw-panel" aria-labelledby="rw-slip-deltas-heading">
                <div className="rw-panel-header">
                  <div className="rw-panel-title-group">
                    <span className="rw-kicker">Solver 2 · Wave Propagation Breakdown</span>
                    <h2 id="rw-slip-deltas-heading" className="rw-panel-title">
                      Launch-by-Launch Before vs After Schedule Slip Deltas
                    </h2>
                  </div>
                  {swapPlan && swapPlan.bestSwapPlan.swaps.length > 0 && (
                    <button
                      type="button"
                      className="rw-btn rw-btn-emerald rw-btn-xs"
                      onClick={() => handleApplySwap(swapPlan)}
                    >
                      <IconSwap size={13} />
                      <span>
                        Apply {formatUsdExact(swapPlan.bestSwapPlan.totalSwapCostUsd)} Optimal Swap
                      </span>
                    </button>
                  )}
                </div>
                <div className="rw-panel-body">
                  {slipResult ? (
                    <div className="rw-table-wrap">
                      <table className="rw-table">
                        <thead>
                          <tr>
                            <th>Jira Launch</th>
                            <th>Baseline Window</th>
                            <th>Slipped Window</th>
                            <th>Before → After</th>
                            <th>Media Spend</th>
                            <th>Witness Path</th>
                          </tr>
                        </thead>
                        <tbody>
                          {slipResult.launchDeltas.map((d) => (
                            <tr key={d.launchId}>
                              <td className="rw-mono">
                                <strong>{d.jiraIssueKey || d.launchCode}</strong>
                                {d.cascadedFromLaunchId ? ' (Cascaded)' : ''}
                              </td>
                              <td>
                                {formatShortDate(d.beforeStartIso)} – {formatShortDate(d.beforeEndIso)}
                              </td>
                              <td>
                                {formatShortDate(d.afterStartIso)} – {formatShortDate(d.afterEndIso)}
                              </td>
                              <td>
                                {formatClearanceShort(d.beforeState)} →{' '}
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
                  ) : (
                    <div className="rw-muted">
                      Drag any launch bar on the timeline or click <strong>+6d Slip</strong> to
                      inspect downstream dependency propagation and tripwire assets.
                    </div>
                  )}
                </div>
              </section>
            </div>
          )}

          {lens === 'rider' && (
            <RiderAuditPanel
              snapshot={snapshot}
              selectedLaunchId={selectedLaunch.id}
              auditResult={riderAuditResult}
              busy={Boolean(busyAction)}
              onRunAudit={handleRunRiderAudit}
              onStageRemediationDraft={handleStageRiderDraft}
              onApplyRecommendedSwap={
                riderAuditResult?.recommendedSwapPlan
                  ? (audit) =>
                      audit.recommendedSwapPlan && handleApplySwap(audit.recommendedSwapPlan)
                  : undefined
              }
            />
          )}

          {lens === 'ledger' && (
            <LedgerAssetsPanel
              snapshot={snapshot}
              clearanceSummary={clearanceSummary}
              events={events}
              stagedDrafts={activeView.stagedDrafts}
              driftAlerts={activeView.activeDriftAlerts}
              revocationResult={revocationResult}
              chainValid={chainValid}
              busy={Boolean(busyAction)}
              isReplayMode={Boolean(replayView)}
              onSimulateRevocation={handleSimulateRevocation}
              onResolveDraft={handleResolveDraft}
              onSelectReplaySequence={(seq) => handleSelectReplaySeq(seq)}
            />
          )}
        </div>

        {/* Contextual Right Evidence Sheet */}
        {selectedEvaluation && (
          <EvidenceSheet
            snapshot={snapshot}
            launch={selectedLaunch}
            evaluation={selectedEvaluation}
            headEventHash={activeView.headEventHash}
            slipDays={slipDays}
            slipResult={slipResult}
            swapPlan={swapPlan}
            busyAction={busyAction}
            isReplayMode={Boolean(replayView)}
            riderPreviewNote={riderPreviewNote}
            onComputeSwap={() => handleComputeSwap()}
            onApplySwap={handleApplySwap}
            onRecordRelease={handleRecordRelease}
            onOpenRiderAudit={() => {
              setLens('rider');
              setActiveBeat(null);
              if (!riderAuditResult) {
                const riderText =
                  selectedLaunch.seededAgencyRiderText || DEFAULT_AGENCY_RIDER_EMAIL;
                handleRunRiderAudit(
                  riderText,
                  buildDefaultRiderAmendments(snapshot),
                  selectedLaunch.id,
                );
              }
            }}
          />
        )}
      </main>

      {/* Unified Bottom Time Rail (SHA-256 Time-Travel Replay Scrubber) */}
      <BottomTimeRail
        events={events}
        activeReplaySeq={replayView?.sequence ?? null}
        slipDays={slipDays}
        slipExposedMediaUsd={slipResult?.newlyExposedMediaUsd ?? 0}
        onSelectReplaySeq={handleSelectReplaySeq}
      />
    </div>
  );
}
