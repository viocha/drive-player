import type { GestureMatchResult, GestureRecognizer } from "@videojs/core/dom";

const DOUBLE_TAP_WINDOW = 300;
const SEEK_EDGE_RATIO = 0.2;

type SurfaceBounds = { left: number; width: number };

export function getVideoDoubleTapRegion(clientX: number, { left, width }: SurfaceBounds) {
  if (!(width > 0) || clientX < left || clientX > left + width) return;
  const ratio = (clientX - left) / width;
  if (ratio < SEEK_EDGE_RATIO) return "left";
  if (ratio >= 1 - SEEK_EDGE_RATIO) return "right";
  return "center";
}

export class DriveTapRecognizer implements GestureRecognizer {
  private lastTapTime = 0;
  private tapTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly getSurfaceBounds: () => SurfaceBounds) {}

  handleUp(matches: GestureMatchResult, event: PointerEvent): void {
    // 自定义双击分区，不使用 Video.js 默认的三等分。
    const region = getVideoDoubleTapRegion(event.clientX, this.getSurfaceBounds());
    const doubleTap = region && matches.resolve("doubletap").find(binding => {
      if (region === "center") return binding.action !== "seekStep";
      return binding.action === "seekStep" && (region === "left" ? (binding.value ?? 0) < 0 : (binding.value ?? 0) > 0);
    });
    if (!doubleTap) {
      this.reset();
      matches.resolve("tap")[0]?.onActivate(event);
      return;
    }

    const now = Date.now();
    if (now - this.lastTapTime <= DOUBLE_TAP_WINDOW) {
      this.clearTimer();
      this.lastTapTime = 0;
      doubleTap.onActivate(event);
      return;
    }

    this.lastTapTime = now;
    this.clearTimer();
    this.tapTimer = setTimeout(() => {
      this.tapTimer = null;
      this.lastTapTime = 0;
      matches.resolve("tap")[0]?.onActivate(event);
    }, DOUBLE_TAP_WINDOW);
  }

  reset(): void {
    this.clearTimer();
    this.lastTapTime = 0;
  }

  private clearTimer(): void {
    if (this.tapTimer === null) return;
    clearTimeout(this.tapTimer);
    this.tapTimer = null;
  }
}
