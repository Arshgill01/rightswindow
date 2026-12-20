import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Id } from '../../../src/domain/rightswindow/types';
import type { BootstrapResponse } from '../../../src/handlers/resolverContract';
import {
  applyThemeToDocument,
  callResolver,
  initializeRuntimeContext,
  saveStudioHandoff,
  type RuntimeContextInfo,
  type StudioHandoffState,
  type ThemeMode,
} from './bridge';
import { McpConnectModal } from './components/McpConnectModal';
import { OnboardingView } from './components/OnboardingView';
import { AutomationConfigView } from './surfaces/AutomationConfigView';
import { CommandModalView } from './surfaces/CommandModalView';
import { GadgetView } from './surfaces/GadgetView';
import { IssueContextView } from './surfaces/IssueContextView';
import { IssuePanelView } from './surfaces/IssuePanelView';
import { RightsStudio } from './surfaces/RightsStudio';
import './styles.css';

function App() {
  const [runtime, setRuntime] = useState<RuntimeContextInfo | null>(null);
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [theme, setTheme] = useState<ThemeMode>('light');
  const [loadError, setLoadError] = useState<string | null>(null);

  const [seedModalOpen, setSeedModalOpen] = useState(false);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);

  const loadBootstrap = useCallback(
    async (ctx: RuntimeContextInfo, campaignId?: Id) => {
      try {
        const res = await callResolver('getBootstrap', {
          projectKey: ctx.projectKey,
          issueKey: ctx.issueKey,
          campaignId,
        });
        setBootstrap(res);
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    },
    [],
  );

  useEffect(() => {
    let mounted = true;
    (async () => {
      const ctx = await initializeRuntimeContext();
      if (!mounted) return;
      setRuntime(ctx);
      setTheme(ctx.theme);
      await loadBootstrap(ctx);
    })();

    const handlePopState = async () => {
      const ctx = await initializeRuntimeContext();
      if (!mounted) return;
      setRuntime(ctx);
      setTheme(ctx.theme);
      await loadBootstrap(ctx);
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      mounted = false;
      window.removeEventListener('popstate', handlePopState);
    };
  }, [loadBootstrap]);

  const handleToggleTheme = () => {
    const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    applyThemeToDocument(next);
  };

  const handleStandaloneNavigateToStudio = useCallback(
    async (handoff: StudioHandoffState) => {
      if (!runtime) return;
      saveStudioHandoff(handoff);
      const url = new URL(window.location.href);
      url.searchParams.set('surface', 'studio');
      url.searchParams.delete('moduleKey');
      url.searchParams.delete('entryPoint');
      window.history.pushState({}, '', url.toString());
      const nextCtx: RuntimeContextInfo = {
        ...runtime,
        surface: 'studio',
        moduleKey: 'rightswindow-studio',
      };
      setRuntime(nextCtx);
      await loadBootstrap(nextCtx, handoff.campaignId);
    },
    [runtime, loadBootstrap],
  );

  if (loadError) {
    return (
      <main className="rw-surface-container">
        <div className="rw-panel">
          <div className="rw-panel-body rw-stack-sm">
            <h1>RightsWindow Connection Error</h1>
            <p className="rw-secondary">{loadError}</p>
            <div>
              <button
                type="button"
                className="rw-btn rw-btn-primary"
                onClick={() => runtime && loadBootstrap(runtime)}
              >
                Retry Connection
              </button>
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (!runtime || !bootstrap) {
    return (
      <main className="rw-surface-container" aria-busy="true">
        <div className="rw-panel">
          <div className="rw-panel-body">
            <span className="rw-kicker">RightsWindow Clearance Engine</span>
            <p className="rw-secondary">Loading 4D campaign rights graph &amp; SHA-256 ledger...</p>
          </div>
        </div>
      </main>
    );
  }

  let surfaceElement: React.ReactNode;

  switch (runtime.surface) {
    case 'issue-panel':
      surfaceElement = (
        <IssuePanelView
          bootstrap={bootstrap}
          issueKey={runtime.issueKey}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onNavigateStandalone={handleStandaloneNavigateToStudio}
        />
      );
      break;

    case 'issue-context':
      surfaceElement = (
        <IssueContextView
          bootstrap={bootstrap}
          issueKey={runtime.issueKey}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onNavigateStandalone={handleStandaloneNavigateToStudio}
        />
      );
      break;

    case 'gadget':
      surfaceElement = (
        <GadgetView
          bootstrap={bootstrap}
          isEditMode={false}
          initialConfig={runtime.gadgetConfig}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onNavigateStandalone={handleStandaloneNavigateToStudio}
        />
      );
      break;

    case 'gadget-edit':
      surfaceElement = (
        <GadgetView
          bootstrap={bootstrap}
          isEditMode={true}
          initialConfig={runtime.gadgetConfig}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onNavigateStandalone={handleStandaloneNavigateToStudio}
        />
      );
      break;

    case 'cmd-slip':
      surfaceElement = (
        <CommandModalView
          mode="slip"
          bootstrap={bootstrap}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onNavigateStandalone={handleStandaloneNavigateToStudio}
        />
      );
      break;

    case 'cmd-audit':
      surfaceElement = (
        <CommandModalView
          mode="audit"
          bootstrap={bootstrap}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onNavigateStandalone={handleStandaloneNavigateToStudio}
        />
      );
      break;

    case 'automation-config':
      surfaceElement = (
        <AutomationConfigView
          initialActionKey={runtime.automationActionKey}
          initialConfig={runtime.automationConfig}
          theme={theme}
          onToggleTheme={handleToggleTheme}
        />
      );
      break;

    case 'project-studio':
    case 'studio':
    default:
      if (!bootstrap.activeCampaign && bootstrap.campaigns.length === 0) {
        surfaceElement = (
          <OnboardingView
            isModal={false}
            onSeeded={async (cid) => {
              const url = new URL(window.location.href);
              if (url.searchParams.get('empty') === '1') {
                url.searchParams.delete('empty');
                window.history.replaceState({}, '', url.toString());
              }
              await loadBootstrap(runtime, cid);
            }}
          />
        );
      } else {
        surfaceElement = (
          <RightsStudio
            bootstrap={bootstrap}
            projectKeyScope={
              runtime.surface === 'project-studio'
                ? runtime.projectKey ?? bootstrap.activeCampaign?.snapshot.projectKey
                : undefined
            }
            theme={theme}
            onToggleTheme={handleToggleTheme}
            onRefreshBootstrap={(cid) => loadBootstrap(runtime, cid)}
            onOpenSeedModal={() => setSeedModalOpen(true)}
            onOpenMcpModal={() => setMcpModalOpen(true)}
          />
        );
      }
      break;
  }

  return (
    <>
      {surfaceElement}

      {seedModalOpen && (
        <OnboardingView
          isModal={true}
          activeCampaignId={bootstrap.activeCampaign?.snapshot.campaignId}
          onClose={() => setSeedModalOpen(false)}
          onSeeded={async (cid) => {
            await loadBootstrap(runtime, cid);
          }}
          onResetComplete={async () => {
            await loadBootstrap(runtime);
          }}
        />
      )}

      {mcpModalOpen && (
        <McpConnectModal
          mcpEndpointUrl={bootstrap.mcpEndpointUrl}
          appAri={bootstrap.appAri}
          activeCampaignId={bootstrap.activeCampaign?.snapshot.campaignId}
          activeProjectKey={bootstrap.activeCampaign?.snapshot.projectKey}
          defaultIssueKey={
            bootstrap.activeCampaign?.snapshot.launches.find(
              (l) => l.launchCode === 'MKT-104' || l.territories.includes('DACH'),
            )?.jiraIssueKey ??
            bootstrap.activeCampaign?.snapshot.launches[0]?.jiraIssueKey ??
            bootstrap.activeCampaign?.snapshot.launches[0]?.launchCode
          }
          onClose={() => setMcpModalOpen(false)}
          onDraftStaged={async () => {
            await loadBootstrap(runtime, bootstrap.activeCampaign?.snapshot.campaignId);
          }}
        />
      )}
    </>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
