type InitialControlsMedia = Pick<HTMLVideoElement, "currentTime" | "readyState" | "seeking" | "paused" | "addEventListener" | "removeEventListener">;

// 首次真实播放进度到达前持有官方控件锁。元数据恢复和拖动定位不能算播放进度。
export function holdControlsUntilPlaybackProgress(
  media: InitialControlsMedia,
  requestLock: () => () => void,
  toggleControls: (visible: boolean) => void,
  isUserActive: () => boolean,
) {
  let release: (() => void) | null = null;
  let baseline = media.currentTime;
  let playing = false;
  const canAdvance = () => !media.paused && !media.seeking && media.readyState >= 2;
  const start = () => {
    if (!release) {
      release = requestLock();
      toggleControls(true);
    }
    baseline = media.currentTime;
    playing = canAdvance();
  };
  const suspend = () => {
    if (!release) return;
    baseline = media.currentTime;
    playing = false;
  };
  const resume = () => {
    if (!release) return;
    baseline = media.currentTime;
    playing = canAdvance();
  };
  const update = () => {
    if (!release) return;
    if (!playing || !canAdvance()) {
      baseline = media.currentTime;
      return;
    }
    if (media.currentTime <= baseline) return;
    const unlock = release;
    release = null;
    // Video.js 释放最后一个控件锁时会主动激活控件；保留释放前的用户活动状态。
    const wasActive = isUserActive();
    unlock();
    if (!wasActive) toggleControls(false);
  };
  const events = [
    ["emptied", start], ["loadstart", start],
    ["loadedmetadata", suspend], ["seeking", suspend],
    ["waiting", suspend], ["pause", suspend],
    ["playing", resume], ["seeked", resume], ["timeupdate", update],
  ] as const;
  for (const [event, listener] of events) media.addEventListener(event, listener);
  start();
  return () => {
    for (const [event, listener] of events) media.removeEventListener(event, listener);
    const unlock = release;
    release = null;
    unlock?.();
  };
}
