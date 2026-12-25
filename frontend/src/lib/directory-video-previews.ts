import type { VideoMediaMetadata } from "./video-metadata";
import { withAbortSignal, withTimeout } from "./abortable-task";

const DIRECTORY_PREVIEW_TIMEOUT_MS = 10_000;

export type CachedVideoPreview = {
  path: string;
  metadata: VideoMediaMetadata & { found: boolean };
  cover: string;
};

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
