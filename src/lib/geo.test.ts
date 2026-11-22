import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { locate } from './geo';
import { AppError } from './errors';

type SuccessCb = (pos: GeolocationPosition) => void;
type ErrorCb = (err: GeolocationPositionError) => void;

function makePos(lat: number, lng: number, accuracy: number): GeolocationPosition {
  return {
    coords: {
      latitude: lat,
      longitude: lng,
      accuracy,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
      toJSON: () => ({}),
    },
    timestamp: Date.now(),
    toJSON: () => ({}),
  };
}

describe('locate', () => {
  let watchSuccess: SuccessCb | null = null;
  let watchError: ErrorCb | null = null;
  let clearWatch: ReturnType<typeof vi.fn>;
  let getCurrentPosition: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    watchSuccess = null;
    watchError = null;
    clearWatch = vi.fn();
    getCurrentPosition = vi.fn();

    vi.stubGlobal('window', { isSecureContext: true });
    vi.stubGlobal('navigator', {
      webdriver: false,
      geolocation: {
        watchPosition: vi.fn((ok: SuccessCb, err: ErrorCb) => {
          watchSuccess = ok;
          watchError = err;
          return 42;
        }),
        clearWatch,
        getCurrentPosition,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('resolves immediately when accuracy meets targetAccuracy', async () => {
    const progress: number[] = [];
    const p = locate({ targetAccuracy: 50, maxAccuracy: 250, settleMs: 8_000, onProgress: (m) => progress.push(m) });

    watchSuccess?.(makePos(6.93, 3.91, 24));
    const fix = await p;

    expect(fix).toEqual({ lat: 6.93, lng: 3.91, accuracy: 24 });
    expect(progress).toEqual([24]);
    expect(clearWatch).toHaveBeenCalledWith(42);
  });

  it('resolves after settleMs for an indoor usable fix (<= 250m) instead of waiting 90s', async () => {
    const p = locate({ targetAccuracy: 50, maxAccuracy: 250, settleMs: 8_000, timeoutMs: 90_000 });

    watchSuccess?.(makePos(6.93, 3.91, 110));
    watchSuccess?.(makePos(6.9301, 3.9101, 78));

    await vi.advanceTimersByTimeAsync(8_000);
    const fix = await p;

    expect(fix).toEqual({ lat: 6.9301, lng: 3.9101, accuracy: 78 });
    expect(clearWatch).toHaveBeenCalledWith(42);
  });

  it('does not settle on a coarse +/-2000m cell-tower fix, nudges GPS, and accepts later refinement', async () => {
    const p = locate({ targetAccuracy: 50, maxAccuracy: 250, settleMs: 8_000, timeoutMs: 90_000 });

    watchSuccess?.(makePos(6.93, 3.91, 2000));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);

    // Simulate nudge returning a refined indoor GPS fix
    const nudgeOk = getCurrentPosition.mock.calls[0]![0] as SuccessCb;
    nudgeOk(makePos(6.9302, 3.9102, 42));

    const fix = await p;
    expect(fix).toEqual({ lat: 6.9302, lng: 3.9102, accuracy: 42 });
  });

  it('rejects with GEO_LOW_ACCURACY when only coarse fixes arrive before timeout', async () => {
    const p = locate({ targetAccuracy: 50, maxAccuracy: 250, timeoutMs: 30_000 });
    const caught = p.then(
      () => null,
      (e: unknown) => (e instanceof AppError ? e : null),
    );

    watchSuccess?.(makePos(6.93, 3.91, 2000));
    await vi.advanceTimersByTimeAsync(30_000);

    const err = await caught;
    expect(err?.code).toBe('GEO_LOW_ACCURACY');
    expect(err?.detail).toBe('2000');
  });

  it('rejects immediately on PERMISSION_DENIED and ignores transient errors', async () => {
    const p = locate({ timeoutMs: 30_000 });
    const caught = p.then(
      () => null,
      (e: unknown) => (e instanceof AppError ? e : null),
    );

    watchError?.({ code: 2, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: '' });
    expect(clearWatch).not.toHaveBeenCalled();

    watchError?.({ code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: '' });
    const err = await caught;
    expect(err?.code).toBe('GEO_DENIED');
    expect(clearWatch).toHaveBeenCalledWith(42);
  });

  it('cancels cleanly when AbortSignal aborts', async () => {
    const controller = new AbortController();
    const p = locate({ signal: controller.signal });
    const caught = p.then(
      () => null,
      (e: unknown) => (e instanceof AppError ? e : null),
    );

    controller.abort();
    const err = await caught;
    expect(err?.code).toBe('GEO_CANCELLED');
    expect(clearWatch).toHaveBeenCalledWith(42);
  });
});
