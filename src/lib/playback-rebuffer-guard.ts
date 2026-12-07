export interface RebufferGuardOptions {
  /** Minimum ahead buffer (seconds) to trigger a cushion hold on `waiting`. */
  triggerThresholdSeconds?: number;
  /** Target ahead buffer (seconds) before auto-resuming playback. */
  targetBufferSeconds?: number;
  /** Maximum time (ms) to hold before relaxing the target threshold. */
  maxHoldMs?: number;
  /** Polling interval (ms) while holding to check buffered range progress. */
  pollIntervalMs?: number;
  /** Optional callback for displaying/clearing a subtle status notice. */
  onNotice?: (message: string | null) => void;
}

export function getBufferedAheadSeconds(video: HTMLVideoElement): number {
  const { buffered, currentTime } = video;
  if (!buffered || buffered.length === 0 || !Number.isFinite(currentTime)) {
    return 0;
  }

  for (let i = 0; i < buffered.length; i += 1) {
    const start = buffered.start(i);
    const end = buffered.end(i);
    if (currentTime >= start - 0.5 && currentTime <= end + 0.25) {
      return Math.max(0, end - currentTime);
    }
  }

  return 0;
}

/**
 * Prevents "play 2 seconds, stall, play 2 seconds" stutter during peak-hour
 * congestion by briefly holding playback when a stall occurs until a healthy
 * buffer cushion has accumulated.
 */
export function attachPlaybackRebufferGuard(
  video: HTMLVideoElement,
  options: RebufferGuardOptions = {}
): () => void {
  const triggerThresholdSeconds = options.triggerThresholdSeconds ?? 2;
  const targetBufferSeconds = options.targetBufferSeconds ?? 12;
  const maxHoldMs = options.maxHoldMs ?? 25_000;
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  const onNotice = options.onNotice;

  let holding = false;
  let holdStartedAt = 0;
  let pollTimer: number | null = null;
  let disposed = false;
  let hasStartedPlaying = false;

  const clearPollTimer = () => {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const releaseHold = (resumePlayback: boolean) => {
    if (!holding) {
      return;
    }
    holding = false;
    holdStartedAt = 0;
    clearPollTimer();
    onNotice?.(null);
    if (resumePlayback && !disposed) {
      void video.play().catch(() => undefined);
    }
  };

  const checkBufferAndMaybeResume = () => {
    if (!holding || disposed) {
      return;
    }

    const ahead = getBufferedAheadSeconds(video);
    const duration = video.duration;
    const remaining =
      Number.isFinite(duration) && duration > 0
        ? Math.max(0, duration - video.currentTime)
        : Number.POSITIVE_INFINITY;

    const effectiveTarget = Number.isFinite(remaining)
      ? Math.min(targetBufferSeconds, Math.max(3, remaining - 2))
      : targetBufferSeconds;

    if (ahead >= effectiveTarget) {
      releaseHold(true);
      return;
    }

    const elapsed = Date.now() - holdStartedAt;
    if (elapsed >= maxHoldMs && ahead >= 3) {
      releaseHold(true);
    }
  };

  const handleWaiting = () => {
    if (
      disposed ||
      holding ||
      !hasStartedPlaying ||
      video.currentTime < 1.5 ||
      video.paused ||
      video.ended
    ) {
      return;
    }

    const duration = video.duration;
    const remaining =
      Number.isFinite(duration) && duration > 0
        ? duration - video.currentTime
        : Number.POSITIVE_INFINITY;

    // Never hold near the very end of the episode.
    if (Number.isFinite(remaining) && remaining <= targetBufferSeconds + 3) {
      return;
    }

    const ahead = getBufferedAheadSeconds(video);
    if (ahead >= triggerThresholdSeconds) {
      return;
    }

    holding = true;
    holdStartedAt = Date.now();
    onNotice?.('网络波动，正在多缓冲几秒以防反复卡顿...');
    try {
      video.pause();
    } catch {
      releaseHold(false);
      return;
    }

    clearPollTimer();
    pollTimer = window.setInterval(checkBufferAndMaybeResume, pollIntervalMs);
  };

  const handlePlaying = () => {
    hasStartedPlaying = true;
    if (holding) {
      releaseHold(false);
    }
  };

  const handlePlay = () => {
    // If the user explicitly hits Play while we are holding, respect them immediately.
    if (holding) {
      releaseHold(false);
    }
  };

  const handleSeeking = () => {
    if (holding) {
      releaseHold(false);
    }
  };

  const handleEnded = () => {
    hasStartedPlaying = false;
    if (holding) {
      releaseHold(false);
    }
  };

  const handleLoadStart = () => {
    hasStartedPlaying = false;
    if (holding) {
      releaseHold(false);
    }
  };

  video.addEventListener('waiting', handleWaiting);
  video.addEventListener('playing', handlePlaying);
  video.addEventListener('loadstart', handleLoadStart);
  video.addEventListener('emptied', handleLoadStart);
  video.addEventListener('progress', checkBufferAndMaybeResume);
  video.addEventListener('canplay', checkBufferAndMaybeResume);
  video.addEventListener('canplaythrough', checkBufferAndMaybeResume);
  video.addEventListener('play', handlePlay);
  video.addEventListener('seeking', handleSeeking);
  video.addEventListener('ended', handleEnded);

  return () => {
    disposed = true;
    releaseHold(false);
    video.removeEventListener('waiting', handleWaiting);
    video.removeEventListener('playing', handlePlaying);
    video.removeEventListener('loadstart', handleLoadStart);
    video.removeEventListener('emptied', handleLoadStart);
    video.removeEventListener('progress', checkBufferAndMaybeResume);
    video.removeEventListener('canplay', checkBufferAndMaybeResume);
    video.removeEventListener('canplaythrough', checkBufferAndMaybeResume);
    video.removeEventListener('play', handlePlay);
    video.removeEventListener('seeking', handleSeeking);
    video.removeEventListener('ended', handleEnded);
  };
}
