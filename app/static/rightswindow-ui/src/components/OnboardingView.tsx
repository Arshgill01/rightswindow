import React, { useEffect, useState } from 'react';
import type { PresetId } from '../../../../src/domain/rightswindow/types';
import type {
  CompatibleProjectInfo,
  ResetDemoSiteResponse,
  SeedPresetCampaignResponse,
} from '../../../../src/handlers/resolverContract';
import { callResolver } from '../bridge';
import { IconBrandGrid, IconShieldCheck } from './Icons';

interface PresetOption {
  id: PresetId;
  title: string;
  budgetLabel: string;
  launchCountLabel: string;
  defaultProjectKey: string;
  summary: string;
}

const PRESET_OPTIONS: PresetOption[] = [
  {
    id: 'q1-global-launch',
    title: 'Q1 Global Product Launch (Hero Story)',
    budgetLabel: '$4.8M Media Spend',
    launchCountLabel: '6 Regional Jira Tickets (MKT-101..106)',
    defaultProjectKey: 'MKT',
    summary:
      'Features Germany MKT-104 +6d schedule slip snapping AUD-12 ($1.4M EMEA exposed), $1,200 AUD-19 min-cost swap (1,167x ROI), APAC MKT-102 fail-closed VO-04 + LOGO-07 exclusivity blocks, and 3-clause agency rider email.',
  },
  {
    id: 'summer-brand-rebrand',
    title: 'Global Brand Rebrand Rollout',
    budgetLabel: '$2.1M Media Spend',
    launchCountLabel: '4 Regional Jira Tickets (BRD-201..204)',
    defaultProjectKey: 'BRD',
    summary:
      'Covers US, UK, EU/DACH, and APAC OOH, Print, and Paid Social launches with Luxury Retail talent likeness exclusivity holds and editorial photography backup swaps.',
  },
  {
    id: 'holiday-broadcast',
    title: 'Q4 Broadcast & Paid Social Blitz',
    budgetLabel: '$3.2M Media Spend',
    launchCountLabel: '4 Regional Jira Tickets (HOL-301..304)',
    defaultProjectKey: 'HOL',
    summary:
      'High-stakes Prime-Time Broadcast TV & Paid Social holiday wave balancing orchestral sync expiry cliffs against territory carve-outs.',
  },
];

export interface OnboardingViewProps {
  activeCampaignId?: string;
  isModal?: boolean;
  onClose?: () => void;
  onSeeded: (campaignId: string) => Promise<void>;
  onResetComplete?: () => Promise<void>;
}

export function OnboardingView({
  activeCampaignId,
  isModal = false,
  onClose,
  onSeeded,
  onResetComplete,
}: OnboardingViewProps) {
  const [selectedPreset, setSelectedPreset] = useState<PresetId>('q1-global-launch');
  const [projects, setProjects] = useState<CompatibleProjectInfo[]>([]);
  const [projectKey, setProjectKey] = useState('MKT');
  const [autoWireGate, setAutoWireGate] = useState(true);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [busy, setBusy] = useState<'seed' | 'reset' | null>(null);
  const [seedReceipt, setSeedReceipt] = useState<SeedPresetCampaignResponse | null>(null);
  const [resetReceipt, setResetReceipt] = useState<ResetDemoSiteResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Lazy project discovery per Section 5.4 guardrail
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await callResolver('listCompatibleProjects', {});
        if (!active) return;
        setProjects(res.projects);
        if (res.projects.length > 0) {
          setProjectKey(res.projects[0].key);
        }
      } catch {
        // Fallback to manual project key input
      } finally {
        if (active) setLoadingProjects(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handlePresetPick = (preset: PresetOption) => {
    setSelectedPreset(preset.id);
    const matchingProj = projects.find((p) => p.key === preset.defaultProjectKey);
    if (matchingProj) {
      setProjectKey(matchingProj.key);
    }
  };

  const handleSeed = async () => {
    setBusy('seed');
    setErrorMsg(null);
    try {
      const selectedProj = projects.find((p) => p.key === projectKey);
      const res = await callResolver('seedPresetCampaign', {
        presetId: selectedPreset,
        projectKey: projectKey.trim() || 'MKT',
        issueTypeId: selectedProj?.issueTypeId,
        autoWireWorkflowGate: autoWireGate,
      });
      setSeedReceipt(res);
      await onSeeded(res.campaign.snapshot.campaignId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleReset = async () => {
    if (!activeCampaignId) return;
    setBusy('reset');
    setErrorMsg(null);
    try {
      const res = await callResolver('resetDemoSite', { campaignId: activeCampaignId });
      setResetReceipt(res);
      await onResetComplete?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const content = (
    <div className="rw-panel" data-testid="onboarding-seed-view">
      <div className="rw-panel-header">
        <div className="rw-panel-title-group">
          <span className="rw-kicker">1-Click Jira Business Project Provisioning</span>
          <h2 className="rw-panel-title">
            <span className="rw-row-wrap">
              <IconBrandGrid size={16} />
              <span>Seed or Reset RightsWindow Demo Campaign</span>
            </span>
          </h2>
        </div>
        {isModal && onClose && (
          <button
            type="button"
            className="rw-btn rw-btn-xs"
            data-testid="btn-close-seed-modal"
            onClick={onClose}
          >
            Close ×
          </button>
        )}
      </div>

      <div className="rw-panel-body rw-stack-md">
        <div className="rw-stack-sm">
          <span className="rw-label">1. Choose Realistic Multi-Territory Campaign Preset</span>
          {PRESET_OPTIONS.map((preset) => {
            const isSelected = selectedPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                className={`rw-beat-btn${isSelected ? ' rw-beat-btn-active' : ''}`}
                data-testid={`preset-card-${preset.id}`}
                onClick={() => handlePresetPick(preset)}
              >
                <div className="rw-stack-sm">
                  <div className="rw-row-wrap">
                    <strong>{preset.title}</strong>
                    <span className="rw-badge rw-badge-cleared">{preset.budgetLabel}</span>
                    <span className="rw-badge rw-badge-neutral">{preset.launchCountLabel}</span>
                  </div>
                  <div className="rw-secondary">{preset.summary}</div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="rw-split-2col">
          <div className="rw-field">
            <label htmlFor="rw-seed-project-select" className="rw-label">
              2. Target Jira Business Project {loadingProjects ? '(Discovering...)' : ''}
            </label>
            {projects.length > 0 ? (
              <select
                id="rw-seed-project-select"
                className="rw-select"
                value={projectKey}
                onChange={(e) => setProjectKey(e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.key}>
                    {p.key} — {p.name} ({p.issueTypeName})
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="rw-seed-project-select"
                type="text"
                className="rw-input"
                value={projectKey}
                onChange={(e) => setProjectKey(e.target.value.toUpperCase())}
                placeholder="MKT"
              />
            )}
          </div>

          <div className="rw-field">
            <span className="rw-label">3. Native Jira Workflow Clearance Gate</span>
            <button
              type="button"
              role="switch"
              aria-checked={autoWireGate}
              className="rw-check-item"
              onClick={() => setAutoWireGate((prev) => !prev)}
            >
              <span>Auto-wire rw-clearance-gate onto Launch Approval transition</span>
              <span className={`rw-badge ${autoWireGate ? 'rw-badge-cleared' : 'rw-badge-neutral'}`}>
                {autoWireGate ? 'Enabled' : 'Fallback Only'}
              </span>
            </button>
            <span className="rw-muted">
              {autoWireGate
                ? 'Auto-wires fail-closed Jira Expression validator; falls back gracefully to real-time DRIFT_DETECTED alarms for non-admin users.'
                : 'Uses non-invasive real-time issue trigger drift monitoring.'}
            </span>
          </div>
        </div>

        {errorMsg && (
          <div className="rw-witness-box" role="alert">
            {errorMsg}
          </div>
        )}

        {seedReceipt && (
          <div className="rw-roi-banner" role="status" data-testid="seed-campaign-receipt">
            <div className="rw-stack-sm">
              <div className="rw-row-wrap">
                <IconShieldCheck size={15} />
                <span>
                  Seeded {seedReceipt.campaign.snapshot.name} in {seedReceipt.durationMs}ms (
                  {seedReceipt.createdIssueKeys.join(', ')})
                </span>
              </div>
              <div>{seedReceipt.workflowGateMessage}</div>
            </div>
          </div>
        )}

        {resetReceipt && (
          <div className="rw-cert-box" role="status" data-testid="reset-demo-receipt">
            <strong>
              Clean Demo Site Reset Completed in {resetReceipt.durationMs}ms
            </strong>
            <div className="rw-secondary">
              Cleaned example tickets: {resetReceipt.deletedIssueKeys.join(', ') || 'All cleared'} (human
              comments preserved; KVS chunks garbage-collected).
            </div>
          </div>
        )}

        <div className="rw-row-between">
          <div className="rw-row-wrap">
            <button
              type="button"
              className="rw-btn rw-btn-primary"
              disabled={Boolean(busy)}
              data-testid="btn-seed-preset-submit"
              onClick={handleSeed}
            >
              {busy === 'seed' ? 'Seeding Jira Campaign...' : 'Seed Selected Demo Campaign (<6s)'}
            </button>

            {activeCampaignId && (
              <button
                type="button"
                className="rw-btn rw-btn-crimson"
                disabled={Boolean(busy)}
                data-testid="btn-reset-demo-site"
                onClick={handleReset}
              >
                {busy === 'reset' ? 'Resetting Site...' : 'Reset Demo Site (<4s)'}
              </button>
            )}
          </div>

          {isModal && onClose && (
            <button type="button" className="rw-btn" onClick={onClose}>
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );

  if (isModal) {
    return (
      <div
        className="rw-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Seed or Reset RightsWindow Demo Campaign"
      >
        <div className="rw-modal-dialog">{content}</div>
      </div>
    );
  }

  return <main className="rw-surface-container">{content}</main>;
}
