import type { TimeSliderState } from "@videojs/core";

// 连续 seek 时组件可能保留首次目标；视觉进度应跟随时间状态中的最新目标。
export function getTimeSliderFillOverride(state: Pick<TimeSliderState, "currentTime" | "duration" | "dragging">, visualFill: string | number | undefined) {
  if (state.dragging || !Number.isFinite(state.duration) || state.duration <= 0 || !Number.isFinite(state.currentTime)) return undefined;
  const percent = Math.max(0, Math.min(100, state.currentTime / state.duration * 100));
  const visualPercent = Number.parseFloat(String(visualFill));
  return Number.isFinite(visualPercent) && Math.abs(percent - visualPercent) > 0.001 ? `${percent.toFixed(3)}%` : undefined;
}

// 将浏览器的多个缓冲时间区间裁剪到当前章节，按完整视频时长转换成百分比。
export function getTimeSliderBufferRanges(buffered: readonly (readonly [number, number])[], duration: number, chapterStart = 0, chapterEnd = duration) {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(chapterStart) || !Number.isFinite(chapterEnd)) return [];
  const ranges: { start: number; end: number }[] = [];
  for (const [start, end] of buffered) {
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const from = Math.max(0, chapterStart, start);
    const to = Math.min(duration, chapterEnd, end);
    if (to > from) ranges.push({ start: from / duration * 100, end: to / duration * 100 });
  }
  return ranges;
}
