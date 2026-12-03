/**
 * Network configuration and connectivity engine for PWA & Web client.
 * Uses the active deployment domain (window.location.origin) by default so
 * Termux/Linux servers with any .env domain connect automatically on first load.
 */

export const DEFAULT_CLOUD_SERVER_URL = '';
export const STORAGE_KEY_SERVER_URL = 'app_remote_server_url';
const MIGRATION_DROP_HARDCODED_DOMAIN_KEY = 'migrated_drop_hardcoded_domain_v1';

// List of stale/expired domain fragments from previous development sessions to automatically sanitize
const DEAD_DOMAIN_FRAGMENTS = ['5cyshpbu4owbrjlcae2vvb-324777233027'];

export interface ServerPreset {
  id: string;
  name: string;
  description: string;
  url: string;
}

/**
 * Extracts target server URL passed from .env or runtime origin:
 * 1. Synchronously preloaded window.__APP_SERVER_CONFIG__.serverUrl (if explicitly configured)
 * 2. Injected window.__APP_ENV_URL__ (from build-time .env)
 * 3. Vite compiler define __APP_ENV_URL__
 * 4. Fallback to current browser origin (window.location.origin)
 */
export function getEnvServerUrl(): string {
  // 1. Check runtime preloaded config
  if (typeof window !== 'undefined' && (window as any).__APP_SERVER_CONFIG__?.serverUrl) {
    const u = String((window as any).__APP_SERVER_CONFIG__.serverUrl).trim().replace(/\/+$/, '');
    if (u.startsWith('http://') || u.startsWith('https://')) {
      return u;
    }
  }

  // 2. Check index.html injected variable
  if (typeof window !== 'undefined' && (window as any).__APP_ENV_URL__) {
    const u = String((window as any).__APP_ENV_URL__).trim().replace(/\/+$/, '');
    if (u.startsWith('http://') || u.startsWith('https://')) {
      return u;
    }
  }

  // 3. Check compile-time Vite define
  try {
    if (typeof __APP_ENV_URL__ !== 'undefined' && __APP_ENV_URL__) {
      const u = String(__APP_ENV_URL__).trim().replace(/\/+$/, '');
      if (u.startsWith('http://') || u.startsWith('https://')) {
        return u;
      }
    }
  } catch {}

  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }

  return DEFAULT_CLOUD_SERVER_URL;
}

export function getServerPresets(): ServerPreset[] {
  const envUrl = getEnvServerUrl();
  return [
    {
      id: 'env-target',
      name: '🎯 当前站点 / 隧道域名 (推荐·同源直连)',
      description: '自动跟随当前访问域名（不跨站绕行，适配各自 .env 隧道）',
      url: envUrl,
    },
    {
      id: 'termux-local',
      name: '📱 手机 Termux 本机服务',
      description: '在手机 Termux 中运行本地服务 (127.0.0.1:3000)',
      url: 'http://127.0.0.1:3000',
    },
    {
      id: 'lan',
      name: '🏠 局域网 WiFi 对战',
      description: '连接同一 WiFi 下的电脑或服务器 (请修改为实际 IP:3000)',
      url: 'http://192.168.1.100:3000',
    },
  ];
}

export const SERVER_PRESETS: ServerPreset[] = getServerPresets();

export function isStandalonePwaEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function getRemoteServerUrl(): string {
  if (typeof window === 'undefined') return '';
  const builtinUrl = getEnvServerUrl();
  const origin = window.location.origin.replace(/\/+$/, '');
  try {
    // One-time cleanup: clear legacy hardcoded m.my66.cc.cd cached when accessing another origin
    if (!localStorage.getItem(MIGRATION_DROP_HARDCODED_DOMAIN_KEY)) {
      const customLegacy = localStorage.getItem(STORAGE_KEY_SERVER_URL);
      if (customLegacy && customLegacy.replace(/\/+$/, '') === 'https://m.my66.cc.cd' && origin !== 'https://m.my66.cc.cd') {
        localStorage.removeItem(STORAGE_KEY_SERVER_URL);
      }
      localStorage.setItem(MIGRATION_DROP_HARDCODED_DOMAIN_KEY, '1');
    }

    // Automatically discard obsolete built-in URLs if built-in target changed
    const lastBuiltin = localStorage.getItem('last_seen_builtin_url');
    if (lastBuiltin && lastBuiltin !== builtinUrl) {
      const custom = localStorage.getItem(STORAGE_KEY_SERVER_URL);
      if (custom === lastBuiltin) {
        localStorage.removeItem(STORAGE_KEY_SERVER_URL);
      }
    }
    localStorage.setItem('last_seen_builtin_url', builtinUrl);

    const custom = localStorage.getItem(STORAGE_KEY_SERVER_URL);
    if (custom) {
      // Auto-sanitize legacy dead domains from old installations
      const isDead = DEAD_DOMAIN_FRAGMENTS.some((fragment) => custom.includes(fragment));
      if (isDead) {
        localStorage.removeItem(STORAGE_KEY_SERVER_URL);
      } else if (custom.startsWith('http://') || custom.startsWith('https://')) {
        return custom.replace(/\/+$/, '');
      }
    }
  } catch {}

  return origin;
}


export function setRemoteServerUrl(url: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = String(url || '').trim().replace(/\/+$/, '');
  const envUrl = getEnvServerUrl();
  const origin = window.location.origin.replace(/\/+$/, '');
  try {
    if (!trimmed || trimmed === envUrl || trimmed === origin) {
      localStorage.removeItem(STORAGE_KEY_SERVER_URL);
    } else {
      localStorage.setItem(STORAGE_KEY_SERVER_URL, trimmed);
    }
  } catch {}
}

export function getWebSocketUrl(): string {
  const remote = getRemoteServerUrl();
  try {
    const urlObj = new URL(remote || window.location.origin);
    const proto = urlObj.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${urlObj.host}/ws`;
  } catch {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }
}

export function resolveApiUrl(url: string): string {
  if (typeof url === 'string' && url.startsWith('/api/')) {
    try {
      const custom = typeof window !== 'undefined' ? localStorage.getItem(STORAGE_KEY_SERVER_URL) : '';
      if (custom && (custom.startsWith('http://') || custom.startsWith('https://'))) {
        return `${custom.replace(/\/+$/, '')}${url}`;
      }
    } catch {}
  }
  return url;
}

export async function testServerConnection(targetUrl?: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const base = (targetUrl || getRemoteServerUrl()).replace(/\/+$/, '');
  const testUrl = `${base}/api/health?t=${Date.now()}`;
  const start = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const rawFetch = (window as any)._originalFetch || window.fetch;
    const res = await rawFetch(testUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: { 'Accept': 'application/json' },
    });
    clearTimeout(timer);
    const latencyMs = Date.now() - start;
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data && data.status === 'ok') {
        return { ok: true, latencyMs };
      }
    }
    return { ok: false, latencyMs, error: `HTTP 响应状态码: ${res.status}` };
  } catch (err: any) {
    const latencyMs = Date.now() - start;
    return {
      ok: false,
      latencyMs,
      error: err?.name === 'AbortError' ? '连接超时 (6s)' : (err?.message || '无法连接该服务器'),
    };
  }
}

let runtimeAuthToken = '';

export function setAuthToken(token: string): void {
  runtimeAuthToken = String(token || '').trim();
}

export function getAuthToken(): string {
  return runtimeAuthToken;
}

function isApiEndpoint(input: RequestInfo | URL): boolean {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  return url.startsWith('/api/') || url.includes('/api/');
}

function injectAuthHeader(input: RequestInfo | URL, init?: RequestInit): RequestInit | undefined {
  if (!runtimeAuthToken || !isApiEndpoint(input)) return init;
  const headers = new Headers(init?.headers || (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined));
  if (!headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${runtimeAuthToken}`);
  }
  return { ...(init || {}), headers };
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const resolved = typeof input === 'string' ? resolveApiUrl(input) : input;
  const rawFetch = (window as any)._originalFetch || window.fetch;
  return rawFetch(resolved, injectAuthHeader(resolved, init));
}

// Global transparent fetch patch for custom server override & Bearer session auth
if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
  try {
    if (!(window as any)._originalFetch) {
      (window as any)._originalFetch = window.fetch.bind(window);
    }
    const originalFetch = (window as any)._originalFetch;
    window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
      const resolved = typeof input === 'string' ? resolveApiUrl(input) : input;
      const nextInit = injectAuthHeader(resolved, init);
      return originalFetch(resolved, nextInit);
    };
  } catch {}
}
