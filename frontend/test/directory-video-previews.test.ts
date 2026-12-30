import { expect, test } from "bun:test";
import { loadDirectoryVideoPreviews, prepareCachedDirectoryPreviews, type CachedVideoPreview } from "../src/lib/directory-video-previews";

const metadata = { found: true, width: 1920, height: 1080, frameRate: 24 };
const entries = Array.from({ length: 5 }, (_, index) => ({ path: `/video-${index + 1}.mp4` }));
const previews = (): CachedVideoPreview[] => entries.map((entry) => ({ path: entry.path, metadata, cover: `cache:${entry.path}` }));

test("第二个视频补图未完成时，后续已有缓存全部立即恢复", async () => {
  const cached = previews();
  cached[1].cover = "";
  const started = Promise.withResolvers<void>();
  const generation = Promise.withResolvers<string>();
  const restored: string[] = [];
  const generated: string[] = [];
  const job = loadDirectoryVideoPreviews(entries, new AbortController().signal, {
    loadCached: async () => cached,
    onCached: (items) => restored.push(...items.filter((item) => item.cover).map((item) => item.path)),
    generateMetadata: async () => { throw new Error("已缓存元信息不应重新获取"); },
    generateCover: async (entry) => {
      expect(restored).toEqual([entries[0].path, entries[2].path, entries[3].path, entries[4].path]);
      generated.push(entry.path);
      started.resolve();
      return generation.promise;
    },
    onMetadata: () => {}, onCover: () => {},
  });
  await started.promise;
  expect(restored).toHaveLength(4);
  expect(generated).toEqual([entries[1].path]);
  generation.reject(new Error("无法解码第二个视频"));
  await job;
  expect(restored).toHaveLength(4);
});

test("失败任务结束后处理后续缺失项，同时只生成一个视频", async () => {
  const cached = previews();
  cached[1].cover = "";
  cached[2].cover = "";
  const started = Promise.withResolvers<void>();
  const second = Promise.withResolvers<string>();
  const calls: string[] = [];
  const shown: string[] = [];
  const job = loadDirectoryVideoPreviews(entries, new AbortController().signal, {
    loadCached: async () => cached, onCached: () => {},
    generateMetadata: async () => metadata,
    generateCover: async (entry) => {
      calls.push(entry.path);
      if (entry.path === entries[1].path) { started.resolve(); return second.promise; }
      return "new-cover";
    },
    onMetadata: () => {}, onCover: (entry) => shown.push(entry.path),
  });
  await started.promise;
  expect(calls).toEqual([entries[1].path]);
  second.reject(new Error("截图失败"));
  await job;
  expect(calls).toEqual([entries[1].path, entries[2].path]);
  expect(shown).toEqual([entries[2].path]);
});


test("两个封面槽位都阻塞时，全部画质仍按可见项优先独立完成", async () => {
  const cached = previews().map(item => ({ ...item, metadata: { ...metadata, found: false }, cover: "" }));
  const slowCovers = Promise.withResolvers<void>();
  const allMetadata = Promise.withResolvers<void>();
  const metadataStarted: string[] = [], coverStarted: string[] = [], shown: string[] = [];
  let activeMetadata = 0, peakMetadata = 0, activeCovers = 0, peakCovers = 0;
  const order = [entries[3], entries[4], ...entries.slice(0, 3)].map(entry => entry.path);
  const job = loadDirectoryVideoPreviews(entries, new AbortController().signal, {
    loadCached: async () => cached, onCached: () => {},
    concurrency: 2,
    prioritize: items => [items[3], items[4], ...items.slice(0, 3)],
    generateMetadata: async entry => {
      activeMetadata++; peakMetadata = Math.max(peakMetadata, activeMetadata);
      metadataStarted.push(entry.path);
      await Promise.resolve();
      activeMetadata--;
      return metadata;
    },
    generateCover: async entry => {
      activeCovers++; peakCovers = Math.max(peakCovers, activeCovers);
      coverStarted.push(entry.path);
      try { await slowCovers.promise; return "cover"; }
      finally { activeCovers--; }
    },
    onMetadata: entry => { shown.push(entry.path); if (shown.length === entries.length) allMetadata.resolve(); },
    onCover: () => {},
  });
  await allMetadata.promise;
  expect(metadataStarted).toEqual(order);
  expect(shown).toEqual(order);
  expect(coverStarted).toEqual(order.slice(0, 2));
  expect(activeCovers).toBe(2);
  expect(peakMetadata).toBe(2);
  slowCovers.resolve();
  await job;
  expect(coverStarted).toEqual(order);
  expect(peakCovers).toBe(2);
});

test("两个画质槽位都阻塞时，全部封面仍独立完成", async () => {
  const cached = previews().map(item => ({ ...item, metadata: { ...metadata, found: false }, cover: "" }));
  const slowMetadata = Promise.withResolvers<void>();
  const allCovers = Promise.withResolvers<void>();
  const metadataStarted: string[] = [], covers: string[] = [];
  const job = loadDirectoryVideoPreviews(entries,new AbortController().signal,{
    loadCached: async () => cached, onCached: () => {},
    concurrency: 2,
    generateMetadata: async entry => { metadataStarted.push(entry.path); await slowMetadata.promise; return metadata; },
    generateCover: async () => "cover",
    onMetadata: () => {},
    onCover: entry => { covers.push(entry.path); if (covers.length === entries.length) allCovers.resolve(); },
  });
  await allCovers.promise;
  expect(covers).toEqual(entries.map(entry => entry.path));
  expect(metadataStarted).toEqual(entries.slice(0,2).map(entry=>entry.path));
  slowMetadata.resolve();
  await job;
  expect(metadataStarted).toEqual(entries.map(entry=>entry.path));
});

test("目录切换后丢弃缓存读取结果，不启动补图", async () => {
  const controller = new AbortController();
  const cache = Promise.withResolvers<CachedVideoPreview[]>();
  let displayed = false;
  let generated = false;
  const job = loadDirectoryVideoPreviews(entries, controller.signal, {
    loadCached: () => cache.promise,
    onCached: () => { displayed = true; },
    generateMetadata: async () => { generated = true; return metadata; },
    generateCover: async () => { generated = true; return "cover"; },
    onMetadata: () => {}, onCover: () => {},
  });
  controller.abort();
  cache.resolve(previews());
  await job;
  expect(displayed).toBe(false);
  expect(generated).toBe(false);
});

test("元信息卡住时按总时限处理下一项，保留已完成封面并丢弃迟到结果", async () => {
  const cached = previews().slice(0, 2);
  cached[0].metadata = { ...metadata, found: false };
  cached.forEach(item => { item.cover = ""; });
  const pending = Promise.withResolvers<typeof metadata>();
  let firstSignal!: AbortSignal;
  const shown: string[] = [], analyzed: string[] = [];
  await loadDirectoryVideoPreviews(entries.slice(0, 2), new AbortController().signal, {
    loadCached: async () => cached, onCached() {},
    generateMetadata: (entry, signal) => { firstSignal = signal; return pending.promise; },
    generateCover: async () => "cover",
    onCover: entry => { shown.push(entry.path); },
    onMetadata: entry => { analyzed.push(entry.path); },
  }, 5);
  expect(firstSignal.aborted).toBe(true);
  expect(firstSignal.reason.name).toBe("TimeoutError");
  expect(shown).toEqual(entries.slice(0, 2).map(entry => entry.path));
  pending.resolve(metadata);
  await new Promise(resolve => setImmediate(resolve));
  expect(analyzed).toEqual([]);
});

test("封面挂起时中止当前项并继续，目录取消也无需等待底层完成", async () => {
  const cached = previews().slice(0, 2).map(item => ({ ...item, cover: "" }));
  const controller = new AbortController();
  const pending = Promise.withResolvers<string>();
  let firstSignal!: AbortSignal;
  const shown: string[] = [];
  await loadDirectoryVideoPreviews(entries.slice(0, 2), controller.signal, {
    loadCached: async () => cached, onCached() {},
    generateMetadata: async () => metadata,
    generateCover: (entry, signal) => {
      if (entry.path === entries[0].path) { firstSignal = signal; return pending.promise; }
      return Promise.resolve("cover");
    },
    onMetadata() {}, onCover: entry => { shown.push(entry.path); },
  }, 5);
  expect(firstSignal.aborted).toBe(true);
  pending.resolve("迟到封面");
  await new Promise(resolve => setImmediate(resolve));
  expect(shown).toEqual([entries[1].path]);

  const entered = Promise.withResolvers<void>();
  let starts = 0;
  const job = loadDirectoryVideoPreviews(entries, controller.signal, {
    loadCached: async () => [], onCached() {},
    generateMetadata: async () => metadata,
    generateCover: () => { starts++; entered.resolve(); return new Promise(() => {}); },
    onMetadata() {}, onCover() {},
  });
  await entered.promise;
  controller.abort();
  await job;
  expect(starts).toBe(1);
});


test("目录准备等待已有封面实际读取，缺失项不触发生成，单项损坏不阻挡列表", async () => {
  const cached = previews().slice(0, 3);
  cached[1].cover = "";
  const pending = Promise.withResolvers<string>();
  const entered = Promise.withResolvers<void>();
  let ready = false;
  const calls: string[] = [];
  const job = prepareCachedDirectoryPreviews(entries.slice(0, 3), new AbortController().signal,
    async () => cached,
    async url => {
      calls.push(url);
      if (url === cached[0].cover) { entered.resolve(); return pending.promise; }
      throw new Error("缓存图片损坏");
    },
  ).then(value => { ready = true; return value; });
  await entered.promise;
  expect(ready).toBe(false);
  expect(calls).toEqual([cached[0].cover, cached[2].cover]);
  pending.resolve("data:image/webp;base64,fixture");
  expect(await job).toEqual([
    { ...cached[0], cover: "data:image/webp;base64,fixture" },
    cached[1],
    { ...cached[2], cover: "" },
  ]);
});

test("缓存读取失败仍可提交目录，取消时不会提交迟到的缓存", async () => {
  const signal = new AbortController().signal;
  expect(await prepareCachedDirectoryPreviews(entries, signal, async () => { throw Error("缓存读取失败"); })).toEqual([]);
  expect(await prepareCachedDirectoryPreviews([], signal, async () => { throw Error("不应调用"); })).toEqual([]);
  const controller = new AbortController();
  const entered = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<string>();
  const job = prepareCachedDirectoryPreviews(entries.slice(0, 1), controller.signal, async () => previews().slice(0, 1), () => {
    entered.resolve();
    return pending.promise;
  });
  await entered.promise;
  controller.abort();
  await expect(job).rejects.toThrow();
  pending.resolve("过期封面");
});
