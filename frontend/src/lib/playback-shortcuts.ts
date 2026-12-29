// 捕获阶段优先处理播放按键，避免侧栏按钮和 Tabs 消费空格、方向键。
export function bindPlaybackShortcuts(target: Document) {
  let forwarding = false;
  const matchShortcut = (event: KeyboardEvent) => {
    if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const element = event.target as Element | null;
    if (element?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
    const paused = event.code === "Space" || event.key === " ";
    return paused || event.key === "ArrowLeft" || event.key === "ArrowRight";
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (forwarding || !matchShortcut(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // 将按键转交给 Video.js 的 document Hotkey，而不是绕过原生状态提示直接执行动作。
    forwarding = true;
    try {
      target.dispatchEvent(new KeyboardEvent("keydown", {
        key: event.code === "Space" ? " " : event.key, code: event.code, repeat: event.repeat,
        bubbles: true, cancelable: true,
      }));
    } finally { forwarding = false; }
  };
  // Video.js 也将容器内的 keyup 当作用户活动；播放快捷键不应唤醒工具栏。
  const handleKeyUp = (event: KeyboardEvent) => {
    if (matchShortcut(event)) event.stopImmediatePropagation();
  };
  target.addEventListener("keydown", handleKeyDown, true);
  target.addEventListener("keyup", handleKeyUp, true);
  return () => {
    target.removeEventListener("keydown", handleKeyDown, true);
    target.removeEventListener("keyup", handleKeyUp, true);
  };
}
