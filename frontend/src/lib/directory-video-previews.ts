import type { VideoMediaMetadata } from "./video-metadata";
import { withAbortSignal, withTimeout } from "./abortable-task";

const DIRECTORY_PREVIEW_TIMEOUT_MS = 10_000;

export type CachedVideoPreview = {
  path: string;
  metadata: VideoMediaMetadata & { found: boolean };
  cover: string;
};

// 缓存封面是本地 HTTP URL，先读取实际图像数据并解码，首次展示时不再等待 HTTP 请求。
export async function prepareCachedCover(url: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("读取缓存封面失败");
  const blob = await response.blob();
  const data = await withAbortSignal(signal, () => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  }));
  const image = new Image();
  image.src = data;
  await withAbortSignal(signal, () => image.decode());
  return data;
}

// 仅准备已缓存的封面和元数据；局部读取失败视为缓存未命中，取消则丢弃整个旧目录。
export async function prepareCachedDirectoryPreviews<T extends { path: string }>(
  entries: T[],
  signal: AbortSignal,
  read: (entries: T[], signal: AbortSignal) => Promise<CachedVideoPreview[]>,
  loadCover: (url: string, signal: AbortSignal) => Promise<string> = prepareCachedCover,
): Promise<CachedVideoPreview[]> {
  signal.throwIfAborted();
  if (entries.length === 0) return [];
  let cached: CachedVideoPreview[];
  try {
    cached = await withTimeout(signal, DIRECTORY_PREVIEW_TIMEOUT_MS, task => read(entries, task));
  } catch {
    signal.throwIfAborted();
    return [];
  }
  const results = cached.map(item => ({ ...item, cover: "" }));
  let next = 0;
  const worker = async () => {
    while (!signal.aborted && next < cached.length) {
      const index = next++;
      const cover = cached[index].cover;
      if (!cover) continue;
      try {
        results[index].cover = await withTimeout(signal, DIRECTORY_PREVIEW_TIMEOUT_MS, task => loadCover(cover, task));
      } catch { /* 缓存文件不可读时，让缺失项在列表展示后重新生成。 */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, cached.length) }, worker));
  signal.throwIfAborted();
  return results;
}

// 先恢复整个目录的缓存，再限量补齐缺失视频；网络等待不能阻挡缓存展示。
export async function loadDirectoryVideoPreviews<T extends { path: string }>(entries: T[], signal: AbortSignal, handlers: {
  loadCached: (entries: T[], signal: AbortSignal) => Promise<CachedVideoPreview[]>;
  onCached: (previews: CachedVideoPreview[]) => void;
  generateMetadata: (entry: T, signal: AbortSignal) => Promise<VideoMediaMetadata>;
  generateCover: (entry: T, signal: AbortSignal) => Promise<string>;
  concurrency?: 1 | 2;
  prioritize?: (entries: T[]) => T[];
  onMetadata: (entry: T, metadata: VideoMediaMetadata) => void;
  onCover: (entry: T, cover: string) => void;
}, timeoutMS = DIRECTORY_PREVIEW_TIMEOUT_MS) {
  if (entries.length === 0 || signal.aborted) return;
  let cached: CachedVideoPreview[];
  try { cached = await withAbortSignal(signal, () => handlers.loadCached(entries, signal)); }
  catch (error) { if (signal.aborted) return; throw error; }
  if (signal.aborted) return;
  handlers.onCached(cached);
  const byPath = new Map(cached.map((preview) => [preview.path, preview]));
  const uncached = entries.filter(entry => {
    const preview = byPath.get(entry.path);
    return !preview?.metadata.found || !preview.cover;
  });
  const missing = handlers.prioritize?.(uncached) ?? uncached;
  // 两条队列分别限制并发、计算超时；任何一项慢请求都不会占用另一条队列的工作槽。
  const runQueue = async <R>(
    items: T[],
    generate: (entry: T, signal: AbortSignal) => Promise<R>,
    onResult: (entry: T, result: R) => void,
  ) => {
    let next = 0;
    const worker = async () => {
      while (!signal.aborted && next < items.length) {
        const entry = items[next++];
        try {
          await withTimeout(signal, timeoutMS, async taskSignal => {
            const result = await generate(entry, taskSignal);
            if (!taskSignal.aborted) onResult(entry, result);
          });
        } catch {
          if (signal.aborted) return;
          // 单项失败或超时不阻止本队列处理下一项，也不影响另一条队列。
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(handlers.concurrency ?? 1, items.length) }, worker));
  };
  await Promise.all([
    runQueue(missing.filter(entry => !byPath.get(entry.path)?.metadata.found), handlers.generateMetadata, handlers.onMetadata),
    runQueue(missing.filter(entry => !byPath.get(entry.path)?.cover), handlers.generateCover, handlers.onCover),
  ]);
}
