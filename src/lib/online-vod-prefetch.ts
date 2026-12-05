import { getRuntimeConfig } from '@/lib/runtime-config';
import { apiFetch } from '@/lib/transport/api-client';

export type OnlineVodPrefetchWindowMode = '30s' | '60s' | 'episode';

export interface OnlineVodPrefetchPreferences {
  enabled: boolean;
  windowMode: OnlineVodPrefetchWindowMode;
}

export type OnlineVodPrefetchTaskState =
  | 'running'
  | 'paused'
  | 'completed'
  | 'stopped';

export interface OnlineVodPrefetchStatus {
  sessionId: string;
  state: OnlineVodPrefetchTaskState;
  windowMode: OnlineVodPrefetchWindowMode;
  queuedCount: number;
  completedCount: number;
  cachedCount: number;
  cacheBytes: number;
  currentRendition: string;
  failureReason: string | null;
  canRetry: boolean;
}

export const ONLINE_VOD_PREFETCH_UPDATED_EVENT =
  'lunatv:online-vod-prefetch-updated';

const ENABLED_STORAGE_KEY = 'onlineVodPrefetchEnabled';
const WINDOW_MODE_STORAGE_KEY = 'onlineVodPrefetchWindowMode';
// 预取控制接口只与本机本地服务交互，超时取宽裕值以防服务异常时请求永久挂起。
const ONLINE_VOD_PREFETCH_TIMEOUT_MS = 10_000;

function isDesktopTarget(): boolean {
  return getRuntimeConfig().APP_TARGET === 'desktop';
}

function normalizeWindowMode(
  value: string | null,
  fallback: OnlineVodPrefetchWindowMode = '30s'
): OnlineVodPrefetchWindowMode {
  if (value === '30s' || value === '60s' || value === 'episode') {
    return value;
  }
  return fallback;
}

function parseStoredBoolean(value: string | null, fallback: boolean): boolean {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

export function readOnlineVodPrefetchPreferences(
  options: { isDesktop?: boolean } = {}
): OnlineVodPrefetchPreferences {
  const desktop = options.isDesktop ?? isDesktopTarget();
  const defaultEnabled = desktop;
  const defaultWindowMode: OnlineVodPrefetchWindowMode = desktop
    ? '60s'
    : '30s';
  if (typeof window === 'undefined') {
    return { enabled: defaultEnabled, windowMode: defaultWindowMode };
  }
  return {
    enabled: parseStoredBoolean(
      window.localStorage.getItem(ENABLED_STORAGE_KEY),
      defaultEnabled
    ),
    windowMode: normalizeWindowMode(
      window.localStorage.getItem(WINDOW_MODE_STORAGE_KEY),
      defaultWindowMode
    ),
  };
}

export function updateOnlineVodPrefetchPreferences(
  update: Partial<OnlineVodPrefetchPreferences>
): OnlineVodPrefetchPreferences {
  const preferences = {
    ...readOnlineVodPrefetchPreferences(),
    ...update,
  };
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(
      ENABLED_STORAGE_KEY,
      String(preferences.enabled)
    );
    window.localStorage.setItem(
      WINDOW_MODE_STORAGE_KEY,
      preferences.windowMode
    );
    window.dispatchEvent(
      new CustomEvent<OnlineVodPrefetchPreferences>(
        ONLINE_VOD_PREFETCH_UPDATED_EVENT,
        { detail: preferences }
      )
    );
  }
  return preferences;
}

async function parsePrefetchResponse<T>(
  responsePromise: Promise<Response>
): Promise<T> {
  const response = await responsePromise;
  if (!response.ok) {
    const payload = await response.text();
    throw new Error(payload || `VOD 预取请求失败 (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export function startOnlineVodPrefetch(
  sessionId: string,
  manifestUrl: string,
  windowMode: OnlineVodPrefetchWindowMode
): Promise<OnlineVodPrefetchStatus> {
  return parsePrefetchResponse<OnlineVodPrefetchStatus>(
    apiFetch('/api/vod-prefetch/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, manifestUrl, windowMode }),
      timeoutMs: ONLINE_VOD_PREFETCH_TIMEOUT_MS,
    })
  );
}

export function advanceOnlineVodPrefetch(
  sessionId: string,
  segmentUrl: string
): Promise<OnlineVodPrefetchStatus> {
  return parsePrefetchResponse<OnlineVodPrefetchStatus>(
    apiFetch('/api/vod-prefetch/session/advance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, segmentUrl }),
      timeoutMs: ONLINE_VOD_PREFETCH_TIMEOUT_MS,
    })
  );
}

export function retryOnlineVodPrefetch(
  sessionId: string
): Promise<OnlineVodPrefetchStatus> {
  return parsePrefetchResponse<OnlineVodPrefetchStatus>(
    apiFetch('/api/vod-prefetch/session/retry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
      timeoutMs: ONLINE_VOD_PREFETCH_TIMEOUT_MS,
    })
  );
}

export function getOnlineVodPrefetchStatus(
  sessionId: string
): Promise<OnlineVodPrefetchStatus | null> {
  return parsePrefetchResponse<OnlineVodPrefetchStatus | null>(
    apiFetch('/api/vod-prefetch/session', {
      searchParams: { sessionId },
      timeoutMs: ONLINE_VOD_PREFETCH_TIMEOUT_MS,
    })
  );
}

export function stopOnlineVodPrefetch(
  sessionId: string
): Promise<OnlineVodPrefetchStatus | null> {
  return parsePrefetchResponse<OnlineVodPrefetchStatus | null>(
    apiFetch('/api/vod-prefetch/session', {
      method: 'DELETE',
      searchParams: { sessionId },
      timeoutMs: ONLINE_VOD_PREFETCH_TIMEOUT_MS,
    })
  );
}
