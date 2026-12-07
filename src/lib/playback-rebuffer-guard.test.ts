import {
  attachPlaybackRebufferGuard,
  getBufferedAheadSeconds,
} from '@/lib/playback-rebuffer-guard';

function createMockTimeRanges(ranges: Array<[number, number]>): TimeRanges {
  return {
    length: ranges.length,
    start: (index: number) => ranges[index][0],
    end: (index: number) => ranges[index][1],
  } as TimeRanges;
}

describe('playback rebuffer guard', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('computes buffered seconds ahead of currentTime', () => {
    const video = document.createElement('video');
    Object.defineProperty(video, 'currentTime', {
      value: 20,
      writable: true,
    });
    Object.defineProperty(video, 'buffered', {
      value: createMockTimeRanges([[10, 35]]),
      writable: true,
    });

    expect(getBufferedAheadSeconds(video)).toBe(15);
  });

  it('holds playback on stall until buffer cushion accumulates, then resumes', () => {
    const video = document.createElement('video');
    let paused = false;
    let bufferedRanges: Array<[number, number]> = [[0, 10.5]];

    Object.defineProperty(video, 'duration', { value: 600, writable: true });
    Object.defineProperty(video, 'currentTime', { value: 10, writable: true });
    Object.defineProperty(video, 'paused', {
      get: () => paused,
    });
    Object.defineProperty(video, 'ended', { value: false });
    Object.defineProperty(video, 'buffered', {
      get: () => createMockTimeRanges(bufferedRanges),
    });

    const pauseSpy = jest.spyOn(video, 'pause').mockImplementation(() => {
      paused = true;
    });
    const playSpy = jest.spyOn(video, 'play').mockImplementation(() => {
      paused = false;
      return Promise.resolve();
    });
    const onNotice = jest.fn();

    const detach = attachPlaybackRebufferGuard(video, {
      targetBufferSeconds: 12,
      onNotice,
    });

    // Waiting before initial playback starts must NOT pause startup.
    video.dispatchEvent(new Event('waiting'));
    expect(pauseSpy).not.toHaveBeenCalled();

    // Once playback has started, a mid-stream stall holds until 12s cushion builds.
    video.dispatchEvent(new Event('playing'));
    video.dispatchEvent(new Event('waiting'));
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenLastCalledWith(
      '网络波动，正在多缓冲几秒以防反复卡顿...'
    );

    // Still not enough buffer (only 5s ahead) -> remains paused
    bufferedRanges = [[0, 15]];
    video.dispatchEvent(new Event('progress'));
    expect(playSpy).not.toHaveBeenCalled();

    // Buffer reaches 12s ahead -> auto-resumes
    bufferedRanges = [[0, 22]];
    video.dispatchEvent(new Event('progress'));
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenLastCalledWith(null);

    detach();
  });

  it('does not hold near the end of an episode', () => {
    const video = document.createElement('video');
    Object.defineProperty(video, 'duration', { value: 100, writable: true });
    Object.defineProperty(video, 'currentTime', { value: 92, writable: true });
    Object.defineProperty(video, 'paused', { value: false });
    Object.defineProperty(video, 'ended', { value: false });
    Object.defineProperty(video, 'buffered', {
      value: createMockTimeRanges([[80, 92.5]]),
    });

    const pauseSpy = jest
      .spyOn(video, 'pause')
      .mockImplementation(() => undefined);
    const detach = attachPlaybackRebufferGuard(video, {
      targetBufferSeconds: 12,
    });

    video.dispatchEvent(new Event('waiting'));
    expect(pauseSpy).not.toHaveBeenCalled();

    detach();
  });
});
