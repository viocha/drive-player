type InitialMedia = Pick<HTMLVideoElement, "currentSrc" | "readyState" | "seeking" | "error" | "addEventListener" | "removeEventListener">;

// 等待媒体初始恢复结束，并保留至少一个无过渡的绘制周期再恢复正常交互动画。
export function waitForInitialPlaybackMotion(
  media: InitialMedia,
  source: string,
  onReady: () => void,
  options: { requestFrame?: typeof requestAnimationFrame; cancelFrame?: typeof cancelAnimationFrame } = {},
) {
  const requestFrame = options.requestFrame ?? requestAnimationFrame;
  const cancelFrame = options.cancelFrame ?? cancelAnimationFrame;
  const events = ["loadedmetadata", "loadeddata", "canplay", "seeked", "play", "playing", "pause", "error", "seeking", "emptied", "loadstart"];
  let frame: number | null = null;
  let disposed = false;
  const ready = () => media.currentSrc === source && (Boolean(media.error) || (media.readyState >= 2 && !media.seeking));
  const cleanup = () => {
    disposed = true;
    if (frame !== null) cancelFrame(frame);
    frame = null;
    for (const event of events) media.removeEventListener(event, check);
  };
  function check() {
    if (disposed) return;
    if (!ready()) {
      if (frame !== null) cancelFrame(frame);
      frame = null;
      return;
    }
    if (frame !== null) return;
    frame = requestFrame(() => {
      frame = null;
      if (disposed || !ready()) return;
      frame = requestFrame(() => {
        frame = null;
        if (disposed || !ready()) return;
        cleanup();
        onReady();
      });
    });
  }
  for (const event of events) media.addEventListener(event, check);
  check();
  return cleanup;
}
