import { expect, test } from "bun:test";
import { createVideoSeekController, type VideoSeekState } from "../src/lib/video-seeking";

function fixture({ frameCallback = true, fastSeek = false, fastSeekRounds = true } = {}) {
  const paints = new Map<number, FrameRequestCallback>();
  const frames = new Map<number, VideoFrameRequestCallback>();
  const timers = new Map<number, { at: number; callback: () => void }>();
  let clock = 0;
  const writes: Array<{ position: number; precise: boolean }> = [];
  const states: VideoSeekState[] = [];
  let id = 0;
  let position = 0;
  const video = Object.assign(new EventTarget(), {
    duration: 120, seeking: false, readyState: 4, paused: false,
    ended: false,
    pause() { this.paused = true; },
    play() { if (this.ended) position = 0; this.paused = false; return Promise.resolve(); },
    ...(frameCallback ? {
      requestVideoFrameCallback(callback: VideoFrameRequestCallback) { frames.set(++id, callback); return id; },
      cancelVideoFrameCallback(key: number) { frames.delete(key); },
    } : {}),
    ...(fastSeek ? { fastSeek(next: number) { position = fastSeekRounds ? Math.floor(next / 10) * 10 : next; writes.push({ position, precise: false }); this.seeking = true; this.dispatchEvent(new Event("seeking")); } } : {}),
  });
  Object.defineProperty(video, "ended", { get: () => position >= video.duration });
  Object.defineProperty(video, "currentTime", {
    get: () => position,
    set: (next: number) => { position = next; writes.push({ position, precise: true }); video.seeking = true; video.dispatchEvent(new Event("seeking")); },
  });
  const media = video as typeof video & { currentTime: number };
  const controller = createVideoSeekController(media, {
    onChange: (state) => states.push(state),
    requestFrame: (callback) => { paints.set(++id, callback); return id; },
    cancelFrame: (key) => { paints.delete(key); },
    now: () => clock,
    scheduleTimeout: (callback, delay) => {
      const key = ++id;
      timers.set(key, { at: clock + delay, callback });
      return () => { timers.delete(key); };
    },
  });
  const present = (time = position) => {
    for (const [key, callback] of Array.from(frames)) {
      frames.delete(key);
      callback(0, { mediaTime: time } as VideoFrameCallbackMetadata);
    }
  };
  const seeked = () => { video.seeking = false; video.dispatchEvent(new Event("seeked")); };
  const paint = () => { for (const [key, callback] of Array.from(paints)) { paints.delete(key); callback(0); } };
  const finish = () => { seeked(); present(); paint(); };
  const advance = (ms: number) => {
    const end = clock + ms;
    while (true) {
      const next = Array.from(timers).filter(([, item]) => item.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      clock = next[1].at;
      next[1].callback();
    }
    clock = end;
  };
  return { controller, video: media, writes, states, frames, paints, timers, advance, present, seeked, paint, finish };
}

test("粗定位尚未完成时，currentTime 已等于目标也必须提交精确定位", () => {
  const f = fixture({ fastSeek: true, fastSeekRounds: false });
  f.controller.beginScrub();
  f.controller.preview(46.5);
  f.controller.endScrub();
  expect(f.writes).toEqual([{ position: 46.5, precise: false }, { position: 46.5, precise: true }]);
  expect(f.controller.pending).toBe(true);
  f.finish();
  expect(f.controller.pending).toBe(false);
  expect(f.video.paused).toBe(false);
  f.controller.destroy();
});

test("高频目标合并，呈现中间帧后只追赶最新目标", async () => {
  const f = fixture();
  const first = f.controller.seek(10);
  f.controller.seek(20);
  const last = f.controller.seek(30);
  expect(f.writes.map((item) => item.position)).toEqual([10]);
  expect(f.controller.position).toBe(30);
  f.seeked();
  f.paint();
  expect(f.writes).toHaveLength(1);
  expect(f.states.at(-1)?.position).toBe(30);
  f.present();
  expect(f.writes).toHaveLength(1);
  f.paint();
  expect(f.writes.map((item) => item.position)).toEqual([10, 30]);
  f.finish();
  expect(await first).toBe(30);
  expect(await last).toBe(30);
  expect(f.controller.pending).toBe(false);
  f.controller.destroy();
});

test("画面先于 seeked 到达时也等待两个信号", () => {
  const f = fixture();
  f.controller.seek(10);
  f.controller.seek(25);
  f.present();
  f.paint();
  expect(f.writes).toHaveLength(1);
  f.seeked();
  f.paint();
  expect(f.writes.map((item) => item.position)).toEqual([10, 25]);
  f.controller.destroy();
});

test("旧画面的回调不会提前放行下一个位置", () => {
  const f = fixture();
  f.controller.seek(10);
  f.controller.seek(30);
  f.present(0);
  f.seeked();
  f.paint();
  expect(f.writes).toHaveLength(1);
  f.present(10);
  f.paint();
  expect(f.writes.map((item) => item.position)).toEqual([10, 30]);
  f.controller.destroy();
});

test("元数据加载后先完成初始位置恢复，再执行用户的最新定位", () => {
  const f = fixture();
  f.video.readyState = 0;
  f.controller.seek(20);
  f.controller.seek(40);
  expect(f.writes).toHaveLength(0);
  f.video.readyState = 4;
  f.video.dispatchEvent(new Event("loadedmetadata"));
  expect(f.writes).toHaveLength(0);
  f.paint();
  expect(f.writes.map((item) => item.position)).toEqual([40]);
  f.controller.destroy();
});

test("滑动期间可粗定位，松手精确定位并恢复播放", () => {
  const f = fixture({ fastSeek: true });
  f.controller.beginScrub();
  f.controller.preview(23.5);
  f.controller.preview(46.5);
  expect(f.video.paused).toBe(true);
  f.controller.endScrub();
  expect(f.writes).toEqual([{ position: 20, precise: false }, { position: 46.5, precise: true }]);
  expect(f.video.paused).toBe(true);
  f.finish();
  expect(f.video.currentTime).toBe(46.5);
  expect(f.video.paused).toBe(false);
  f.controller.destroy();
});

test("松手立即跳过未完成的中间位置，排队的最终提交也立即生效", async () => {
  const f = fixture();
  f.controller.beginScrub();
  f.controller.preview(10);
  f.controller.preview(60);
  const committed = f.controller.seek(60);
  f.controller.endScrub();
  expect(f.writes.map((item) => item.position)).toEqual([10, 60]);
  expect(f.frames.size).toBe(1);
  f.video.dispatchEvent(new Event("seeked"));
  f.paint();
  expect(f.controller.pending).toBe(true);
  f.finish();
  expect(await committed).toBe(60);
  expect(f.video.paused).toBe(false);
  f.controller.destroy();
});

test("连续手势保留最新目标和播放状态，暂停视频不会被自动播放", () => {
  const f = fixture();
  f.controller.beginScrub();
  f.controller.preview(10);
  f.controller.endScrub();
  f.controller.beginScrub();
  f.controller.preview(40);
  f.finish();
  expect(f.controller.position).toBe(40);
  f.controller.endScrub();
  f.finish();
  expect(f.video.paused).toBe(false);
  f.video.pause();
  f.controller.beginScrub();
  f.controller.preview(55);
  f.controller.endScrub();
  f.finish();
  expect(f.video.paused).toBe(true);
  f.controller.destroy();
});

test("临时暂停保留用户播放状态，等待定位时的主动暂停和播放可改变最终状态", () => {
  const f = fixture();
  f.controller.beginScrub();
  f.controller.preview(20);
  expect(f.video.paused).toBe(true);
  expect(f.controller.playbackPaused).toBe(false);
  f.controller.endScrub();
  expect(f.controller.playbackPaused).toBe(false);
  expect(f.controller.setPlaybackPaused(true)).toBe(true);
  f.finish();
  expect(f.video.paused).toBe(true);
  expect(f.controller.playbackPaused).toBeNull();
  f.controller.beginScrub();
  f.controller.preview(40);
  expect(f.controller.playbackPaused).toBe(true);
  expect(f.controller.setPlaybackPaused(false)).toBe(true);
  f.controller.endScrub();
  f.finish();
  expect(f.video.paused).toBe(false);
  expect(f.controller.setPlaybackPaused(true)).toBe(false);
  f.controller.destroy();
});

test("没有视频帧 API 时使用 seeked 与绘制周期，来源切换清理待处理目标", async () => {
  const f = fixture({ frameCallback: false });
  const pending = f.controller.seek(10);
  f.controller.seek(20);
  f.seeked();
  expect(f.writes).toHaveLength(1);
  f.paint();
  expect(f.writes.map((item) => item.position)).toEqual([10, 20]);
  f.video.dispatchEvent(new Event("emptied"));
  await pending;
  expect(f.paints.size).toBe(0);
  f.controller.destroy();
  f.video.dispatchEvent(new Event("seeked"));
  expect(f.writes).toHaveLength(2);
});

test("慢预览在预算内保留，预算用尽后只追赶最新目标", () => {
  const f = fixture();
  f.controller.beginScrub();
  f.controller.preview(10);
  f.advance(100);
  f.controller.preview(30);
  f.advance(100);
  f.controller.preview(50);
  f.advance(299);
  expect(f.writes.map((item) => item.position)).toEqual([10]);
  f.advance(1);
  expect(f.writes.map((item) => item.position)).toEqual([10, 50]);
  expect(f.frames.size).toBe(1);
  f.advance(100);
  f.controller.preview(80);
  f.advance(399);
  expect(f.writes).toHaveLength(2);
  f.advance(1);
  expect(f.writes.map((item) => item.position)).toEqual([10, 50, 80]);
  f.controller.endScrub();
  expect(f.writes.at(-1)).toEqual({ position: 80, precise: true });
  f.finish();
  expect(f.video.paused).toBe(false);
  expect(f.timers.size).toBe(0);
  f.controller.destroy();
});

test("旧位置已解码时保留一次绘制，不因新目标取消画面", () => {
  const f = fixture();
  f.controller.beginScrub();
  f.controller.preview(10);
  f.controller.preview(50);
  f.advance(490);
  f.seeked();
  f.present();
  f.advance(100);
  expect(f.writes.map((item) => item.position)).toEqual([10]);
  f.paint();
  expect(f.writes.map((item) => item.position)).toEqual([10, 50]);
  f.controller.destroy();
  expect(f.timers.size).toBe(0);
});

test("小幅抖动不抢占；手指停止后排队的大幅目标仍可追赶", () => {
  const f = fixture();
  f.controller.beginScrub();
  f.controller.preview(10);
  f.controller.preview(14.99);
  f.advance(1000);
  expect(f.writes).toHaveLength(1);
  f.controller.preview(15);
  expect(f.writes.map((item) => item.position)).toEqual([10, 15]);
  f.controller.destroy();
  expect(f.timers.size).toBe(0);
});

test("seeked 后帧回调缺失，已具备数据时在超时后继续绘制并追赶", () => {
  const f = fixture();
  f.controller.beginScrub();
  f.controller.preview(10);
  f.controller.preview(40);
  f.seeked();
  f.advance(149);
  f.paint();
  expect(f.writes).toHaveLength(1);
  f.advance(1);
  expect(f.frames.size).toBe(0);
  f.paint();
  expect(f.writes.map((item) => item.position)).toEqual([10, 40]);
  f.controller.destroy();
});

test("精确定位回调缺失时不提前报告缺少数据的画面；数据就绪后恢复原播放", () => {
  const f = fixture();
  f.controller.beginScrub();
  f.controller.preview(15);
  f.controller.endScrub();
  f.video.readyState = 1;
  f.seeked();
  f.advance(500);
  f.paint();
  expect(f.controller.pending).toBe(true);
  expect(f.video.paused).toBe(true);
  f.video.readyState = 2;
  f.video.dispatchEvent(new Event("loadeddata"));
  f.advance(150);
  f.paint();
  expect(f.controller.pending).toBe(false);
  expect(f.video.paused).toBe(false);
  f.controller.destroy();
  expect(f.timers.size).toBe(0);
});

test("来源切换清理所有预览计时器，旧目标不会在新视频执行", () => {
  const f = fixture();
  f.controller.beginScrub();
  f.controller.preview(10);
  f.controller.preview(50);
  f.video.dispatchEvent(new Event("emptied"));
  f.advance(1000);
  expect(f.writes.map((item) => item.position)).toEqual([10]);
  expect(f.timers.size).toBe(0);
  f.controller.destroy();
});

test("播放中拖到末尾保持暂停，缺少最后一帧也完成定位", () => {
  const f = fixture({ fastSeek: true });
  f.controller.beginScrub();
  f.controller.preview(120);
  f.controller.endScrub();
  f.video.readyState = 1;
  f.seeked();
  f.paint();
  expect(f.controller.pending).toBe(false);
  expect(f.controller.playbackPaused).toBeNull();
  expect(f.video.paused).toBe(true);
  expect(f.video.currentTime).toBe(120);
  expect(f.frames.size).toBe(0);
  expect(f.timers.size).toBe(0);
  // 主动播放才从头重播。
  void f.video.play();
  expect(f.video.currentTime).toBe(0);
  expect(f.video.paused).toBe(false);
  f.controller.destroy();
});

test("从末尾移回视频中间，仍按拖动前的状态恢复或暂停", () => {
  const f = fixture();
  f.controller.beginScrub();
  f.controller.preview(120);
  f.seeked();
  f.paint();
  f.controller.preview(60);
  f.controller.endScrub();
  f.finish();
  expect(f.video.currentTime).toBe(60);
  expect(f.video.paused).toBe(false);
  f.video.pause();
  f.controller.beginScrub();
  f.controller.preview(120);
  f.controller.endScrub();
  f.seeked(); f.paint();
  expect(f.video.paused).toBe(true);
  f.controller.beginScrub();
  f.controller.preview(90);
  f.controller.endScrub();
  f.finish();
  expect(f.video.currentTime).toBe(90);
  expect(f.video.paused).toBe(true);
  f.controller.destroy();
});

test("靠近末尾时精确定位到 duration 不能被近似位置合并", () => {
  const f = fixture();
  f.video.currentTime = 119.998;
  f.seeked();
  f.controller.beginScrub();
  f.controller.preview(120);
  f.controller.endScrub();
  expect(f.writes.at(-1)?.position).toBe(120);
  f.seeked(); f.paint();
  expect(f.video.currentTime).toBe(120);
  expect(f.video.paused).toBe(true);
  f.controller.destroy();
});

test("用户点击跳转与滑动松手后均隐藏加载指示，直到目标帧已呈现", () => {
  const f = fixture();
  void f.controller.seek(30);
  expect(f.states.at(-1)?.userSeeking).toBe(true);
  f.seeked();
  expect(f.states.at(-1)?.userSeeking).toBe(true);
  f.present();
  expect(f.states.at(-1)?.userSeeking).toBe(true);
  f.paint();
  expect(f.states.at(-1)?.userSeeking).toBe(false);
  f.controller.beginScrub();
  expect(f.states.at(-1)?.userSeeking).toBe(true);
  f.controller.preview(45);
  f.controller.endScrub();
  expect(f.states.at(-1)?.scrubbing).toBe(false);
  expect(f.states.at(-1)?.userSeeking).toBe(true);
  f.finish();
  expect(f.states.at(-1)?.userSeeking).toBe(false);
  f.controller.destroy();
});

test("原生恢复位置和普通加载不隐藏 Spinner，定位失败后解除隐藏", () => {
  const f = fixture();
  f.video.currentTime = 15;
  expect(f.states.at(-1)?.pending).toBe(true);
  expect(f.states.at(-1)?.userSeeking).toBe(false);
  f.seeked();
  expect(f.states.at(-1)?.userSeeking).toBe(false);
  void f.controller.seek(70);
  expect(f.states.at(-1)?.userSeeking).toBe(true);
  f.video.dispatchEvent(new Event("error"));
  expect(f.states.at(-1)?.userSeeking).toBe(false);
  f.controller.destroy();
});
