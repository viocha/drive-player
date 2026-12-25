import { expect, test } from "bun:test";
import type { GestureMatchResult } from "@videojs/core/dom";
import { DriveTapRecognizer, getVideoDoubleTapRegion } from "../src/lib/playback-tap-gestures";

test("两侧各 20% 快进快退，中间 60%，基于播放器实际宽度", () => {
  for (const width of [392, 1280]) {
    const bounds = { left: 40, width };
    const at = (ratio: number) => getVideoDoubleTapRegion(bounds.left + width * ratio, bounds);
    expect([at(0), at(0.19), at(0.21), at(0.33), at(0.5), at(0.67), at(0.79), at(0.81), at(1)]).toEqual([
      "left", "left", "center", "center", "center", "center", "center", "right", "right",
    ]);
    expect(at(-0.01)).toBeUndefined();
    expect(at(1.01)).toBeUndefined();
  }
  expect(getVideoDoubleTapRegion(0, { left: 0, width: 0 })).toBeUndefined();
});

test("双击按实际分区触发原有快退、中心操作、快进", () => {
  const actions: string[] = [];
  const recognizer = new DriveTapRecognizer(() => ({ left: 100, width: 1000 }));
  const bindings = [
    { action: "seekStep", value: -10, onActivate: () => actions.push("back") },
    { action: "toggleFullscreen", onActivate: () => actions.push("center") },
    { action: "seekStep", value: 10, onActivate: () => actions.push("forward") },
  ];
  const matches = { resolve: (type: string) => type === "doubletap" ? bindings : [] } as unknown as GestureMatchResult;
  for (const clientX of [200, 350, 600, 850, 1050]) {
    const event = { clientX } as PointerEvent;
    recognizer.handleUp(matches, event);
    recognizer.handleUp(matches, event);
  }
  expect(actions).toEqual(["back", "center", "center", "center", "forward"]);
  recognizer.reset();
});
