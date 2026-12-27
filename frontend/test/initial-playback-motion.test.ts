import { expect, test } from "bun:test";
import { waitForInitialPlaybackMotion } from "../src/lib/initial-playback-motion";

const source = "http://localhost/video.mp4";
function fixture() {
  const media = Object.assign(new EventTarget(), {
    currentSrc: source, readyState: 0, seeking: false, error: null as MediaError | null,
  });
  let id = 0;
  const frames = new Map<number, FrameRequestCallback>();
  let completed = 0;
  const bind = (expected = source) => waitForInitialPlaybackMotion(media, expected, () => completed++, {
    requestFrame: (callback) => { frames.set(++id, callback); return id; },
    cancelFrame: (key) => { frames.delete(key); },
  });
  const paint = () => {
    for (const [key, callback] of Array.from(frames)) {
      frames.delete(key);
      callback(0);
    }
  };
  return { media, frames, bind, paint, get completed() { return completed; } };
}

test("打开视频时等待初始定位与无过渡绘制周期才恢复动画", () => {
  const f = fixture();
  f.bind();
  f.media.readyState = 1;
  f.media.dispatchEvent(new Event("loadedmetadata"));
  f.paint();
  expect(f.completed).toBe(0);
  f.media.seeking = true;
  f.media.readyState = 3;
  f.media.dispatchEvent(new Event("canplay"));
  f.paint();
  expect(f.completed).toBe(0);
  f.media.seeking = false;
  f.media.dispatchEvent(new Event("seeked"));
  f.paint();
  expect(f.completed).toBe(0);
  f.paint();
  expect(f.completed).toBe(1);
  f.media.dispatchEvent(new Event("playing"));
  f.paint();
  expect(f.completed).toBe(1);
});

test("旧视频的就绪事件不能恢复新视频的动画", () => {
  const f = fixture();
  f.media.readyState = 4;
  const next = source + "?next";
  f.bind(next);
  f.media.dispatchEvent(new Event("loadeddata"));
  f.paint();
  f.paint();
  expect(f.completed).toBe(0);
  f.media.currentSrc = next;
  f.media.dispatchEvent(new Event("canplay"));
  f.paint();
  f.paint();
  expect(f.completed).toBe(1);
});

test("就绪后的再次定位与关闭播放器会取消未完成的绘制", () => {
  const f = fixture();
  const cleanup = f.bind();
  f.media.readyState = 2;
  f.media.dispatchEvent(new Event("canplay"));
  f.paint();
  f.media.seeking = true;
  f.media.dispatchEvent(new Event("seeking"));
  f.paint();
  expect(f.completed).toBe(0);
  f.media.seeking = false;
  f.media.dispatchEvent(new Event("seeked"));
  f.paint();
  cleanup();
  f.paint();
  expect(f.completed).toBe(0);
  expect(f.frames.size).toBe(0);
});

test("视频错误后恢复交互动画但不再等待媒体数据", () => {
  const f = fixture();
  f.bind();
  f.media.error = { code: 4, message: "unsupported" } as MediaError;
  f.media.dispatchEvent(new Event("error"));
  f.paint();
  f.paint();
  expect(f.completed).toBe(1);
});
