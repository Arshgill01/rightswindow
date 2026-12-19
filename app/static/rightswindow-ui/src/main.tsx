import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Id } from '../../../src/domain/rightswindow/types';
import type { BootstrapResponse } from '../../../src/handlers/resolverContract';
import {
  applyThemeToDocument,
  callResolver,
  initializeRuntimeContext,
  type RuntimeContextInfo,
  type ThemeMode,
} from './bridge';
import { RightsStudio } from './surfaces/RightsStudio';
import './styles.css';

function App() {
  const [runtime, setRuntime] = useState<RuntimeContextInfo | null>(null);
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [theme, setTheme] = useState<ThemeMode>('light');
  const [loadError, setLoadError] = useState<string | null>(null);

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

  return (
    <RightsStudio
      bootstrap={bootstrap}
      projectKeyScope={runtime.surface === 'project-studio' ? runtime.projectKey : undefined}
      theme={theme}
      onToggleTheme={handleToggleTheme}
      onRefreshBootstrap={(cid) => loadBootstrap(runtime, cid)}
    />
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
