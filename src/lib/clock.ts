import { supabase } from './supabase';

let serverOffsetMs = 0;
let lastSyncAt = 0;
let inflight: Promise<number> | null = null;
const SYNC_TTL_MS = 5 * 60_000;

/** Current timestamp adjusted for detected client-vs-server clock skew. */
export function serverNowMs(): number {
  return Date.now() + serverOffsetMs;
}

/** Current known offset in milliseconds (`serverTime - Date.now()`). */
export function getServerClockOffsetMs(): number {
  return serverOffsetMs;
}

/** Updates the clock offset from any authoritative server ISO timestamp. */
export function applyServerTimeHint(serverIso: string | null | undefined): void {
  if (!serverIso) return;
  const parsed = Date.parse(serverIso);
  if (!Number.isFinite(parsed)) return;
  serverOffsetMs = parsed - Date.now();
  lastSyncAt = Date.now();
}

/**
 * Syncs the client's clock offset against Postgres `server_now()` (with an HTTP
 * `Date` header fallback if the migration has not been applied yet).
 * Safe to call repeatedly; results are cached for 5 minutes.
 */
export async function syncServerClock(force = false): Promise<number> {
  if (!force && lastSyncAt > 0 && Date.now() - lastSyncAt < SYNC_TTL_MS) {
    return serverOffsetMs;
  }
  if (inflight) return inflight;

  inflight = (async () => {
    try {
      const t0 = Date.now();
      const { data, error } = await supabase.rpc('server_now');
      const t1 = Date.now();
      if (!error && typeof data === 'string') {
        const parsed = Date.parse(data);
        if (Number.isFinite(parsed)) {
          const mid = Math.round((t0 + t1) / 2);
          serverOffsetMs = parsed - mid;
          lastSyncAt = t1;
          return serverOffsetMs;
        }
      }
    } catch {
      // Fall through to HTTP Date header fallback
    }

    if (typeof fetch === 'function' && typeof window !== 'undefined') {
      try {
        const t0 = Date.now();
        const res = await fetch(window.location.origin, { method: 'HEAD', cache: 'no-store' });
        const t1 = Date.now();
        const dateHeader = res.headers.get('date');
        if (dateHeader) {
          const parsed = Date.parse(dateHeader);
          if (Number.isFinite(parsed)) {
            const mid = Math.round((t0 + t1) / 2);
            serverOffsetMs = parsed - mid;
            lastSyncAt = t1;
            return serverOffsetMs;
          }
        }
      } catch {
        // Offline or blocked; keep existing offset (default 0)
      }
    }

    return serverOffsetMs;
  })().finally(() => {
    inflight = null;
  });

  return inflight;
}
