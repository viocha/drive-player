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
  generateBoth?: (entry: T, signal: AbortSignal, onMetadata: (metadata: VideoMediaMetadata) => void, onCover: (cover: string) => void) => Promise<void>;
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
  let next = 0;
  const worker = async () => {
    while (!signal.aborted && next < missing.length) {
      const entry = missing[next++];
      const preview = byPath.get(entry.path);
      try {
        await withTimeout(signal, timeoutMS, async taskSignal => {
          const onMetadata = (metadata: VideoMediaMetadata) => {
            if (!taskSignal.aborted) handlers.onMetadata(entry, metadata);
          };
          const onCover = (cover: string) => {
            if (!taskSignal.aborted) handlers.onCover(entry, cover);
          };
          const generateBoth = handlers.generateBoth;
          if (!preview?.metadata.found && !preview?.cover && generateBoth) {
            await Promise.allSettled([Promise.resolve().then(() => generateBoth(entry, taskSignal, onMetadata, onCover))]);
            return;
          }
          await Promise.allSettled([
            !preview?.metadata.found ? Promise.resolve().then(() => handlers.generateMetadata(entry, taskSignal)).then(onMetadata) : Promise.resolve(),
            !preview?.cover ? Promise.resolve().then(() => handlers.generateCover(entry, taskSignal)).then(onCover) : Promise.resolve(),
          ]);
        });
      } catch (error) {
        if (signal.aborted) return;
        if (!(error instanceof DOMException && error.name === "TimeoutError")) throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(handlers.concurrency ?? 1, missing.length) }, worker));
}
