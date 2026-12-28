type SeekMedia = Pick<HTMLVideoElement, "currentTime" | "duration" | "ended" | "seeking" | "readyState" | "paused" | "pause" | "play" | "addEventListener" | "removeEventListener"> & {
  fastSeek?: (position: number) => void;
  requestVideoFrameCallback?: HTMLVideoElement["requestVideoFrameCallback"];
  cancelVideoFrameCallback?: HTMLVideoElement["cancelVideoFrameCallback"];
};

export type VideoSeekState = { position: number; pending: boolean; scrubbing: boolean; userSeeking: boolean };
type SeekTarget = { position: number; precise: boolean };
export const VIDEO_SEEK_COMPLETE_EVENT = "drive-video-seek-complete";
export const VIDEO_SEEK_STATE_EVENT = "drive-video-seek-state";

const PREVIEW_STALE_MS = 500;
const PREVIEW_STALE_DISTANCE = 5;
const FRAME_CALLBACK_TIMEOUT_MS = 150;

// 一次只解码一个位置；正常情况下先呈现画面，过时且缓慢的预览则让位于最新目标。
export function createVideoSeekController(video: SeekMedia, options: {
  onChange: (state: VideoSeekState) => void;
  requestFrame?: typeof requestAnimationFrame;
  cancelFrame?: typeof cancelAnimationFrame;
  now?: () => number;
  scheduleTimeout?: (callback: () => void, delay: number) => () => void;
}) {
  const requestFrame = options.requestFrame ?? requestAnimationFrame;
  const cancelFrame = options.cancelFrame ?? cancelAnimationFrame;
  const now = options.now ?? (() => performance.now());
  const scheduleTimeout = options.scheduleTimeout ?? ((callback, delay) => {
    const timer = setTimeout(callback, delay);
    return () => clearTimeout(timer);
  });
  let pending: SeekTarget | null = null;
  let active: SeekTarget | null = null;
  let frameReady = false;
  let seekReady = false;
  let frameCallback: number | null = null;
  let paintCallback: number | null = null;
  let cancelPreviewDeadline: (() => void) | null = null;
  let cancelFrameDeadline: (() => void) | null = null;
  let seekStartedAt = 0;
  let scrubbing = false;
  let playbackPaused: boolean | null = null;
  let disposed = false;
  let position = video.currentTime;
  const completions: Array<(position: number) => void> = [];

  const atEnd = (time: number) => Number.isFinite(video.duration) && video.duration > 0 && time >= video.duration;
  const notify = () => options.onChange({
    position,
    pending: Boolean(active || pending || video.seeking),
    scrubbing,
    // 含松手后的精确定位；原生恢复播放位置不属于用户发起的定位。
    userSeeking: Boolean(scrubbing || active || pending),
  });
  const settle = () => {
    for (const resolve of completions.splice(0)) resolve(video.currentTime);
    if (!scrubbing && playbackPaused !== null) {
      // 到达末尾时调用 play() 会从头播放，只有用户主动播放才允许重播。
      if (video.ended || atEnd(video.currentTime)) video.pause();
      else if (!playbackPaused) void video.play().catch(() => notify());
      playbackPaused = null;
      notify();
    }
  };
  const clearPreviewDeadline = () => {
    cancelPreviewDeadline?.();
    cancelPreviewDeadline = null;
  };
  const clearFrameDeadline = () => {
    cancelFrameDeadline?.();
    cancelFrameDeadline = null;
  };
  const cancelCallbacks = () => {
    clearPreviewDeadline();
    clearFrameDeadline();
    if (frameCallback !== null) video.cancelVideoFrameCallback?.(frameCallback);
    if (paintCallback !== null) cancelFrame(paintCallback);
    frameCallback = null;
    paintCallback = null;
  };

  const finishFrame = () => {
    if (!active || !seekReady || !frameReady || paintCallback !== null) return;
    clearPreviewDeadline();
    clearFrameDeadline();
    const target = active;
    paintCallback = requestFrame(() => {
      if (active !== target) return;
      paintCallback = null;
      active = null;
      pump();
    });
  };
  // 已完成定位、已有可显示数据却迟迟没有帧通知时，允许下一次绘制继续。
  const scheduleFrameFallback = () => {
    if (!active || !seekReady || frameReady || cancelFrameDeadline || video.seeking) return;
    const target = active;
    cancelFrameDeadline = scheduleTimeout(() => {
      cancelFrameDeadline = null;
      if (disposed || active !== target || !seekReady || frameReady || video.seeking) return;
      if (video.readyState < 2) return;
      if (frameCallback !== null) video.cancelVideoFrameCallback?.(frameCallback);
      frameCallback = null;
      frameReady = true;
      finishFrame();
    }, FRAME_CALLBACK_TIMEOUT_MS);
  };
  // 不因每次手指移动而取消下载；只有旧定位超过等待预算、且新目标明显偏离时才抢占。
  const refreshPreviewDeadline = () => {
    clearPreviewDeadline();
    if (!scrubbing || !active || !pending || pending.precise ||
        Math.abs(pending.position - active.position) < PREVIEW_STALE_DISTANCE ||
        (seekReady && (frameReady || video.readyState >= 2))) return;
    const target = active;
    const catchUp = () => {
      cancelPreviewDeadline = null;
      if (disposed || active !== target || !scrubbing || !pending || pending.precise ||
          Math.abs(pending.position - target.position) < PREVIEW_STALE_DISTANCE ||
          (seekReady && (frameReady || video.readyState >= 2))) return;
      cancelCallbacks();
      active = null;
      pump(true);
    };
    const remaining = PREVIEW_STALE_MS - (now() - seekStartedAt);
    if (remaining <= 0) catchUp();
    else cancelPreviewDeadline = scheduleTimeout(catchUp, remaining);
  };
  const watchFrame = () => {
    if (!video.requestVideoFrameCallback) return;
    const target = active;
    frameCallback = video.requestVideoFrameCallback((_now, frame) => {
      if (active !== target) return;
      frameCallback = null;
      if (disposed || !active) return;
      // 排除 seek 开始前已经排入合成队列的旧画面。
      if (Math.abs(frame.mediaTime - video.currentTime) > 0.25) {
        watchFrame();
        return;
      }
      frameReady = true;
      finishFrame();
    });
  };
  function pump(interrupt = false) {
    if (disposed || active || (!interrupt && video.seeking) || video.readyState === 0) return;
    const next = pending;
    pending = null;
    if (!next) {
      position = video.currentTime;
      notify();
      settle();
      return;
    }
    // 末尾精确定位不能被近似位置合并；已处于末尾时也无需等待不存在的新帧。
    if (!video.seeking && (atEnd(next.position)
      ? atEnd(video.currentTime)
      : Math.abs(next.position - video.currentTime) < 0.005 && video.readyState >= 2)) {
      pump();
      return;
    }
    active = next;
    seekStartedAt = now();
    frameReady = !video.requestVideoFrameCallback;
    seekReady = false;
    watchFrame();
    if (!next.precise && video.fastSeek) video.fastSeek(next.position);
    else video.currentTime = next.position;
    notify();
  }
  const request = (next: number, precise: boolean, immediate = false) => {
    if (disposed || !Number.isFinite(next)) return;
    position = Math.max(0, Math.min(next, Number.isFinite(video.duration) ? video.duration : next));
    // 同一目标的 React 重渲染不重复 seek；松手仍可将粗定位提升为精确定位。
    if (!immediate && pending?.position === position && pending.precise === precise) return;
    if (!pending && active?.position === position && (active.precise || !precise)) return;
    if (immediate && active) {
      // 松手后直接提交最终位置，不再等待过时的中间画面或网络请求。
      cancelCallbacks();
      active = null;
    }
    pending = { position, precise };
    notify();
    pump(immediate);
    refreshPreviewDeadline();
  };
  const onSeeking = () => {
    if (!active && !pending) position = video.currentTime;
    notify();
  };
  const onSeeked = () => {
    if (video.seeking) return;
    if (!active) { pump(); return; }
    seekReady = true;
    // duration 是结束边界，定位完成后可能没有新的解码帧或 HAVE_CURRENT_DATA。
    if (atEnd(active.position) && (video.ended || atEnd(video.currentTime))) {
      if (frameCallback !== null) video.cancelVideoFrameCallback?.(frameCallback);
      frameCallback = null;
      frameReady = true;
    }
    notify();
    finishFrame();
    scheduleFrameFallback();
    refreshPreviewDeadline();
  };
  const onDataReady = () => {
    scheduleFrameFallback();
    refreshPreviewDeadline();
  };
  const onMetadata = () => {
    if (!pending || paintCallback !== null) return;
    // 让 loadedmetadata 的恢复播放位置处理先结束，再执行用户排队的定位。
    paintCallback = requestFrame(() => { paintCallback = null; pump(); });
  };
  const reset = () => {
    cancelCallbacks();
    active = null;
    pending = null;
    scrubbing = false;
    playbackPaused = null;
    position = video.currentTime;
    notify();
    for (const resolve of completions.splice(0)) resolve(position);
  };
  video.addEventListener("seeking", onSeeking);
  video.addEventListener("seeked", onSeeked);
  video.addEventListener("loadedmetadata", onMetadata);
  video.addEventListener("loadeddata", onDataReady);
  video.addEventListener("canplay", onDataReady);
  video.addEventListener("emptied", reset);
  video.addEventListener("error", reset);

  return {
    get position() { return active || pending || scrubbing ? position : video.currentTime; },
    get pending() { return Boolean(active || pending || video.seeking); },
    get scrubbing() { return scrubbing; },
    get playbackPaused() { return playbackPaused; },
    setPlaybackPaused(paused: boolean) {
      if (playbackPaused === null || disposed) return false;
      playbackPaused = paused;
      if (paused) video.pause();
      notify();
      return true;
    },
    beginScrub() {
      if (disposed || scrubbing) return;
      if (!active && !pending) position = video.currentTime;
      scrubbing = true;
      playbackPaused ??= video.paused;
      video.pause();
      notify();
    },
    preview(next: number) { request(next, false); },
    endScrub() {
      if (disposed || !scrubbing) return;
      scrubbing = false;
      request(position, true, true);
      notify();
    },
    seek(next: number) {
      if (disposed || !Number.isFinite(next)) return Promise.resolve(video.currentTime);
      return new Promise<number>((resolve) => {
        completions.push(resolve);
        request(next, true);
      });
    },
    destroy() {
      if (disposed) return;
      reset();
      disposed = true;
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("loadedmetadata", onMetadata);
      video.removeEventListener("loadeddata", onDataReady);
      video.removeEventListener("canplay", onDataReady);
      video.removeEventListener("emptied", reset);
      video.removeEventListener("error", reset);
    },
  };
}

export type VideoSeekController = ReturnType<typeof createVideoSeekController>;
export const videoSeekControllers = new WeakMap<HTMLVideoElement, VideoSeekController>();
