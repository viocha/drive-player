import { afterEach, beforeEach, expect, test } from "bun:test";
import { bindPlaybackShortcuts } from "../src/lib/playback-shortcuts";

class TestKeyboardEvent extends Event {
  constructor(type: string, options: KeyboardEventInit = {}) {
    super(type, options);
    const { key = "", code = "", ctrlKey = false, altKey = false, metaKey = false, shiftKey = false, repeat = false, isComposing = false } = options;
    Object.assign(this, { key, code, ctrlKey, altKey, metaKey, shiftKey, repeat, isComposing });
  }
}

const originalKeyboardEvent = Object.getOwnPropertyDescriptor(globalThis, "KeyboardEvent");
beforeEach(() => Object.defineProperty(globalThis, "KeyboardEvent", { configurable: true, value: TestKeyboardEvent }));
afterEach(() => {
  if (originalKeyboardEvent) Object.defineProperty(globalThis, "KeyboardEvent", originalKeyboardEvent);
  else Reflect.deleteProperty(globalThis, "KeyboardEvent");
});

function key(target: EventTarget, name: string, options: KeyboardEventInit = {}, type = "keydown") {
  const event = new TestKeyboardEvent(type, { cancelable: true, key: name, code: name === " " ? "Space" : name, ...options });
  target.dispatchEvent(event);
  return event;
}

test("全局空格、方向键转交原生 Hotkey，松键不唤醒控件，关闭后清理监听器", () => {
  const target = new EventTarget();
  const cleanup = bindPlaybackShortcuts(target as Document);
  const keys: unknown[] = [];
  target.addEventListener("keydown", (event) => {
    const keyboard = event as KeyboardEvent;
    keys.push([keyboard.key, keyboard.repeat]);
  });
  target.addEventListener("keyup", () => keys.push("keyup"));
  expect(key(target, " ").defaultPrevented).toBe(true);
  key(target, "ArrowRight");
  key(target, "ArrowLeft");
  key(target, " ", { repeat: true });
  key(target, "ArrowLeft", {}, "keyup");
  expect(keys).toEqual([[" ", false], ["ArrowRight", false], ["ArrowLeft", false], [" ", true]]);
  expect(key(target, "ArrowLeft", { ctrlKey: true }).defaultPrevented).toBe(false);
  cleanup();
  expect(key(target, " ").defaultPrevented).toBe(false);
  key(target, "ArrowRight", {}, "keyup");
  expect(keys.at(-1)).toBe("keyup");
});

test("输入框和输入法不转交播放快捷键", () => {
  class EditableTarget extends EventTarget { closest() { return this; } }
  const editor = new EditableTarget();
  const cleanup = bindPlaybackShortcuts(editor as unknown as Document);
  expect(key(editor, " ").defaultPrevented).toBe(false);
  expect(key(editor, "ArrowLeft").defaultPrevented).toBe(false);
  cleanup();
  const target = new EventTarget();
  const stop = bindPlaybackShortcuts(target as Document);
  expect(key(target, " ", { isComposing: true }).defaultPrevented).toBe(false);
  stop();
});
