import type { FullContext } from '@forge/bridge';
import type {
  ResolverErrorPayload,
  ResolverMethodMap,
  ResolverMethodName,
  ResolverResponse,
} from '../../../src/handlers/resolverContract';

export type SurfaceRoute =
  | 'studio'
  | 'project-studio'
  | 'issue-panel'
  | 'issue-context'
  | 'gadget'
  | 'gadget-edit'
  | 'cmd-slip'
  | 'cmd-audit'
  | 'automation-config';

export type StudioLens = 'matrix' | 'slip' | 'rider' | 'ledger';

export type ThemeMode = 'light' | 'dark';

export interface StudioHandoffState {
  campaignId?: string;
  launchId?: string;
  slipDays?: number;
  lens?: StudioLens;
  autoComputeSwap?: boolean;
  riderText?: string;
}

export interface RuntimeContextInfo {
  isForge: boolean;
  surface: SurfaceRoute;
  moduleKey: string;
  projectKey?: string;
  issueKey?: string;
  automationActionKey?: string;
  gadgetConfig?: Record<string, unknown>;
  automationConfig?: Record<string, unknown>;
  theme: ThemeMode;
}

export class BridgeRpcError extends Error {
  readonly code: ResolverErrorPayload['code'];
  readonly details?: Record<string, unknown>;

  constructor(payload: ResolverErrorPayload) {
    super(payload.message);
    this.name = 'BridgeRpcError';
    this.code = payload.code;
    this.details = payload.details;
  }
}

const STUDIO_HANDOFF_STORAGE_KEY = 'rw:studio-handoff:v1';
const THEME_STORAGE_KEY = 'rw:theme-mode:v1';

const AUTOMATION_GET_ACTION_KEYS = new Set([
  'list-campaigns',
  'evaluate-launch-clearance',
  'simulate-date-slip',
  'compute-min-cost-swap',
  'audit-rights-rider',
  'inspect-asset-blast-radius',
  'inspect-audit-forensics',
]);

export function isForgeHost(): boolean {
  const g = globalThis as unknown as { __bridge?: { callBridge?: unknown } };
  return Boolean(g.__bridge && typeof g.__bridge.callBridge === 'function');
}

type ForgeBridgeModule = typeof import('@forge/bridge');
let forgeBridgePromise: Promise<ForgeBridgeModule> | null = null;

async function getForgeBridge(): Promise<ForgeBridgeModule> {
  if (!forgeBridgePromise) {
    forgeBridgePromise = import('@forge/bridge');
  }
  return forgeBridgePromise;
}

type MockModule = typeof import('./mockData');
let mockModulePromise: Promise<MockModule> | null = null;

async function getMockEngine(): Promise<MockModule> {
  if (!mockModulePromise) {
    mockModulePromise = import('./mockData');
  }
  return mockModulePromise;
}

export async function callResolver<M extends ResolverMethodName>(
  method: M,
  request: ResolverMethodMap[M]['req'],
): Promise<ResolverMethodMap[M]['res']> {
  if (isForgeHost()) {
    const { invoke } = await getForgeBridge();
    const raw = await invoke<ResolverResponse<ResolverMethodMap[M]['res']> | ResolverMethodMap[M]['res']>(
      method,
      request as Record<string, unknown>,
    );
    if (raw && typeof raw === 'object' && 'ok' in raw) {
      if (raw.ok === false) {
        throw new BridgeRpcError(raw);
      }
      return raw.data;
    }
    return raw as ResolverMethodMap[M]['res'];
  }

  const mock = await getMockEngine();
  return mock.invokeStandaloneMock(method, request);
}

export function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.setAttribute('data-color-mode', theme);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

export function detectInitialTheme(forgeColorMode?: string | null): ThemeMode {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const urlTheme = params.get('theme');
    if (urlTheme === 'dark' || urlTheme === 'light') {
      return urlTheme;
    }
  }
  if (forgeColorMode === 'dark' || forgeColorMode === 'light') {
    return forgeColorMode;
  }
  if (typeof document !== 'undefined') {
    const attrMode =
      document.documentElement.getAttribute('data-color-mode') ||
      document.documentElement.getAttribute('data-theme');
    if (attrMode === 'dark' || attrMode === 'light') {
      return attrMode;
    }
  }
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'dark' || stored === 'light') {
      return stored;
    }
  } catch {
    // Ignore
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function mapModuleKeyToSurface(
  moduleKey: string,
  extension?: Record<string, unknown>,
  urlParams?: URLSearchParams,
): { surface: SurfaceRoute; automationActionKey?: string } {
  const explicitSurface = urlParams?.get('surface') as SurfaceRoute | null;
  if (
    explicitSurface &&
    [
      'studio',
      'project-studio',
      'issue-panel',
      'issue-context',
      'gadget',
      'gadget-edit',
      'cmd-slip',
      'cmd-audit',
      'automation-config',
    ].includes(explicitSurface)
  ) {
    return {
      surface: explicitSurface,
      automationActionKey:
        urlParams?.get('actionKey') ??
        (AUTOMATION_GET_ACTION_KEYS.has(moduleKey) ? moduleKey : 'evaluate-launch-clearance'),
    };
  }

  const entryPoint = String(extension?.entryPoint ?? urlParams?.get('entryPoint') ?? '');

  if (moduleKey === 'rightswindow-project-studio') {
    return { surface: 'project-studio' };
  }
  if (moduleKey === 'rightswindow-issue-panel') {
    return { surface: 'issue-panel' };
  }
  if (moduleKey === 'rightswindow-issue-context') {
    return { surface: 'issue-context' };
  }
  if (moduleKey === 'rightswindow-risk-gadget') {
    return { surface: entryPoint === 'edit' ? 'gadget-edit' : 'gadget' };
  }
  if (moduleKey === 'rw-cmd-slip') {
    return { surface: 'cmd-slip' };
  }
  if (moduleKey === 'rw-cmd-audit') {
    return { surface: 'cmd-audit' };
  }
  if (
    AUTOMATION_GET_ACTION_KEYS.has(moduleKey) ||
    String(extension?.type ?? '').includes('automation')
  ) {
    const actionKey = AUTOMATION_GET_ACTION_KEYS.has(moduleKey)
      ? moduleKey
      : String(extension?.actionKey ?? 'evaluate-launch-clearance');
    return { surface: 'automation-config', automationActionKey: actionKey };
  }
  return { surface: 'studio' };
}

export async function initializeRuntimeContext(): Promise<RuntimeContextInfo> {
  const urlParams =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : undefined;

  if (isForgeHost()) {
    const { view } = await getForgeBridge();
    try {
      await view.theme.enable();
    } catch {
      // Host may already manage theme tokens
    }
    const ctx: FullContext = await view.getContext();
    const ext = (ctx.extension ?? {}) as Record<string, unknown>;
    const issueObj = (ext.issue ?? {}) as Record<string, unknown>;
    const projectObj = (ext.project ?? {}) as Record<string, unknown>;

    const { surface, automationActionKey } = mapModuleKeyToSurface(ctx.moduleKey, ext, urlParams);
    const theme = detectInitialTheme(ctx.theme?.colorMode ?? null);
    applyThemeToDocument(theme);

    return {
      isForge: true,
      surface,
      moduleKey: ctx.moduleKey,
      projectKey:
        typeof projectObj.key === 'string'
          ? projectObj.key
          : urlParams?.get('projectKey') ?? undefined,
      issueKey:
        typeof issueObj.key === 'string'
          ? issueObj.key
          : urlParams?.get('issueKey') ?? undefined,
      automationActionKey,
      gadgetConfig: (ext.gadgetConfiguration as Record<string, unknown> | undefined) ?? undefined,
      automationConfig: (ext.configuration as Record<string, unknown> | undefined) ?? undefined,
      theme,
    };
  }

  const moduleKey = urlParams?.get('moduleKey') ?? 'rightswindow-studio';
  const { surface, automationActionKey } = mapModuleKeyToSurface(moduleKey, undefined, urlParams);
  const theme = detectInitialTheme(null);
  applyThemeToDocument(theme);

  return {
    isForge: false,
    surface,
    moduleKey,
    projectKey: urlParams?.get('projectKey') ?? (surface === 'project-studio' ? 'MKT' : undefined),
    issueKey:
      urlParams?.get('issueKey') ??
      (surface === 'issue-panel' || surface === 'issue-context' ? 'MKT-104' : undefined),
    automationActionKey,
    theme,
  };
}

export function saveStudioHandoff(state: StudioHandoffState): void {
  try {
    window.sessionStorage.setItem(STUDIO_HANDOFF_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage limits
  }
}

export function consumeStudioHandoff(): StudioHandoffState | null {
  try {
    const raw = window.sessionStorage.getItem(STUDIO_HANDOFF_STORAGE_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(STUDIO_HANDOFF_STORAGE_KEY);
    return JSON.parse(raw) as StudioHandoffState;
  } catch {
    return null;
  }
}

export async function navigateToStudio(
  handoff: StudioHandoffState,
  onStandaloneNavigate?: (handoff: StudioHandoffState) => void,
): Promise<void> {
  saveStudioHandoff(handoff);
  if (isForgeHost()) {
    const { router, view, NavigationTarget } = await getForgeBridge();
    try {
      await router.navigate({
        target: NavigationTarget.Module,
        moduleKey: 'rightswindow-studio',
      });
      await view.close().catch(() => {});
      return;
    } catch {
      await router.open({
        target: NavigationTarget.Module,
        moduleKey: 'rightswindow-studio',
      });
      return;
    }
  }

  if (onStandaloneNavigate) {
    onStandaloneNavigate(handoff);
    return;
  }
  const url = new URL(window.location.href);
  url.searchParams.set('surface', 'studio');
  url.searchParams.delete('moduleKey');
  window.history.pushState({}, '', url.toString());
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export async function submitViewPayload(payload: Record<string, unknown>): Promise<boolean> {
  if (isForgeHost()) {
    const { view } = await getForgeBridge();
    await view.submit(payload);
    return true;
  }
  return false;
}

export async function closeModalView(): Promise<boolean> {
  if (isForgeHost()) {
    const { view } = await getForgeBridge();
    await view.close();
    return true;
  }
  return false;
}

export async function launchRovoOfficer(prompt: string): Promise<'opened_host' | 'fallback_drawer'> {
  if (isForgeHost()) {
    try {
      const { rovo } = await getForgeBridge();
      const enabled = await rovo.isEnabled().catch(() => true);
      if (enabled) {
        await rovo.open({
          type: 'forge',
          agentKey: 'rightswindow-clearance-officer',
          agentName: 'RightsWindow Clearance Officer',
          prompt,
        });
        return 'opened_host';
      }
    } catch {
      // Fall back to contextual prompt drawer
    }
  }
  return 'fallback_drawer';
}

export function createCommandId(prefix = 'cmd'): string {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}
