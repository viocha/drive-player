import { expect, test } from "bun:test";
import { getTimeSliderBufferRanges, getTimeSliderFillOverride } from "../src/lib/time-slider-progress";

test("连续快进退期间进度条跟随最新目标", () => {
  for (const [currentTime, percent] of [[20, "16.667%"], [25, "20.833%"], [30, "25.000%"], [25, "20.833%"]] as const) {
    expect(getTimeSliderFillOverride({ currentTime, duration: 120, dragging: false }, "12.5%")).toBe(percent);
  }
});

test("正常播放和拖动使用组件自身进度，未知时长不补写", () => {
  expect(getTimeSliderFillOverride({ currentTime: 15, duration: 120, dragging: false }, "12.5%")).toBeUndefined();
  expect(getTimeSliderFillOverride({ currentTime: 20, duration: 120, dragging: true }, "12.5%")).toBeUndefined();
  expect(getTimeSliderFillOverride({ currentTime: 20, duration: 0, dragging: false }, "0%")).toBeUndefined();
});

test("缓冲区间保持断开，不把最右端以前的未缓冲区间填满", () => {
  expect(getTimeSliderBufferRanges([[0, 20], [60, 80]], 100)).toEqual([
    { start: 0, end: 20 }, { start: 60, end: 80 },
  ]);
  expect(getTimeSliderBufferRanges([[60, 80]], 100)).toEqual([{ start: 60, end: 80 }]);
});

test("章节边界按整条时间轴比例裁剪缓冲区间", () => {
  expect(getTimeSliderBufferRanges([[0, 20], [30, 60], [75, 90]], 100, 10, 50)).toEqual([
    { start: 10, end: 20 }, { start: 30, end: 50 },
  ]);
  expect(getTimeSliderBufferRanges([[0, 20], [30, 60], [75, 90]], 100, 50, 100)).toEqual([
    { start: 50, end: 60 }, { start: 75, end: 90 },
  ]);
});

test("未知时长、空区间和无效数据不绘制缓冲，超出时长的部分裁剪", () => {
  expect(getTimeSliderBufferRanges([],100)).toEqual([]);
  expect(getTimeSliderBufferRanges([[0, 20]],0)).toEqual([]);
  expect(getTimeSliderBufferRanges([[0, 20]],Infinity)).toEqual([]);
  expect(getTimeSliderBufferRanges([[5, 5], [10, 8], [NaN, 30], [-10, 5], [90, 110]],100)).toEqual([
    { start: 0, end: 5 }, { start: 90, end: 100 },
  ]);
});
