import { expect, test } from "bun:test";
import { holdControlsUntilPlaybackProgress } from "../src/lib/initial-controls";

function fixture() {
  const media = Object.assign(new EventTarget(), {currentTime: 0, readyState: 0, seeking: false, paused: false});
  let locked = 0, acquired = 0, released = 0, shown = 0;
  let active = true;
  const toggle = (visible: boolean) => { active = visible; if (visible) shown++; };
  const bind = () => holdControlsUntilPlaybackProgress(media, () => {
    locked++; acquired++;
    return () => { locked--; released++; if (!locked) active = true; };
  }, toggle, () => active);
  const event = (name: string) => media.dispatchEvent(new Event(name));
  return {media, bind, event, toggle, get active(){return active}, get locked(){return locked}, get acquired(){return acquired}, get released(){return released}, get shown(){return shown}};
}

test("加载、可播放事件以及恢复播放位置不启动倒计时，播放真实推进才释放", () => {
  const f=fixture(); const cleanup=f.bind();
  expect(f.locked).toBe(1);
  f.event("loadstart"); f.event("loadedmetadata");
  f.media.readyState=3;
  f.event("canplay"); f.event("playing");
  expect(f.locked).toBe(1);
  f.media.seeking=true; f.media.currentTime=83; f.event("seeking");
  f.media.seeking=false; f.event("timeupdate"); f.event("seeked");
  expect(f.locked).toBe(1);
  f.event("playing"); f.event("timeupdate");
  expect(f.locked).toBe(1);
  f.media.currentTime=83.2; f.event("timeupdate");
  expect(f.locked).toBe(0); expect(f.released).toBe(1);
  f.event("timeupdate"); f.event("waiting"); f.event("playing");
  expect(f.acquired).toBe(1);
  cleanup(); expect(f.released).toBe(1);
});

test("初始暂停、缓冲停顿不释放，正常播放后切换视频重新保持控件", () => {
  const f=fixture(); const cleanup=f.bind();
  f.media.readyState=4; f.media.paused=true; f.event("pause");
  f.media.currentTime=10; f.event("timeupdate");
  expect(f.locked).toBe(1);
  f.media.paused=false; f.event("playing");
  f.event("waiting"); f.media.currentTime=10.2; f.event("timeupdate");
  expect(f.locked).toBe(1);
  f.event("playing"); f.media.currentTime=10.4; f.event("timeupdate");
  expect(f.released).toBe(1);
  f.media.currentTime=0; f.media.readyState=0; f.event("emptied"); f.event("loadstart");
  expect(f.locked).toBe(1); expect(f.acquired).toBe(2);
  cleanup(); expect(f.locked).toBe(0);
  f.event("loadstart"); expect(f.acquired).toBe(2);
});

test("首次加载期间手动隐藏，首帧推进后仍隐藏", () => {
  const f = fixture(); const cleanup = f.bind();
  f.event("loadstart");
  f.toggle(false);
  f.event("loadedmetadata");
  f.media.readyState = 4;
  f.event("playing");
  f.media.currentTime = 0.25; f.event("timeupdate");
  expect(f.released).toBe(1);
  expect(f.active).toBe(false);
  cleanup();
});

test("加载事件不重复激活，主动重新显示后保持显示", () => {
  const f = fixture(); const cleanup = f.bind();
  f.toggle(false);
  f.event("loadstart");
  expect(f.active).toBe(false);
  f.toggle(true);
  f.media.readyState = 4; f.event("playing");
  f.media.currentTime = 0.25; f.event("timeupdate");
  expect(f.released).toBe(1);
  expect(f.active).toBe(true);
  cleanup();
});
