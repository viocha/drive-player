import { afterEach, expect, mock, test } from "bun:test";

let failInitialization = true, active = 0, maximumActive = 0;
const metadata = { media: { track: [{ "@type": "Video", Width: 1920, Height: 1080, FrameRate: 24 }] } };
const parser = {
  async analyzeData(_size: number, read: (length: number, offset: number) => Promise<Uint8Array>) {
    active++; maximumActive = Math.max(maximumActive, active);
    try { await read(8, 0); return metadata; }
    finally { active--; }
  },
};
mock.module("mediainfo.js", () => ({
  default: async () => {
    if (failInitialization) { failInitialization = false; throw new Error("WASM 加载失败"); }
    return parser;
  },
  isTrackType: (track: { "@type": string }, type: string) => track["@type"] === type,
}));
mock.module("mediainfo.js/MediaInfoModule.wasm?url", () => ({ default: "mediainfo.wasm" }));

let createSource: (...args: any[]) => any = () => { throw new Error("容器不可用"); };
mock.module("../src/lib/video-keyframes", () => ({ createKeyframeSource: (...args: any[]) => createSource(...args) }));

const { analyzeVideoMetadata } = await import("../src/lib/video-metadata");
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const response = () => new Response(new Uint8Array(8), { status: 206 });
const expected = { width: 1920, height: 1080, frameRate: 24 };

test("WASM 初始化失败后可重试", async () => {
  globalThis.fetch = (async () => response()) as typeof fetch;
  await expect(analyzeVideoMetadata("first", 100, new AbortController().signal)).rejects.toThrow("WASM 加载失败");
  expect(await analyzeVideoMetadata("retry", 100, new AbortController().signal)).toEqual(expected);
});

test("取消卡住的读取释放解析队列，跳过已取消的排队项并忽略迟到响应", async () => {
  const entered = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Response>();
  const urls: string[] = [];
  globalThis.fetch = (async src => {
    urls.push(String(src));
    if (src === "stuck") { entered.resolve(); return late.promise; }
    return response();
  }) as typeof fetch;
  const first = new AbortController();
  const job = analyzeVideoMetadata("stuck", 100, first.signal);
  await entered.promise;
  const skipped = new AbortController();
  const waiting = analyzeVideoMetadata("skip", 100, skipped.signal);
  skipped.abort();
  await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  const next = analyzeVideoMetadata("next", 100, new AbortController().signal);
  first.abort();
  await expect(job).rejects.toMatchObject({ name: "AbortError" });
  expect(await next).toEqual(expected);
  expect(urls).toEqual(["stuck", "next"]);
  late.resolve(response());
  await new Promise(resolve => setImmediate(resolve));
  expect(active).toBe(0);
  expect(maximumActive).toBe(1);
});

test("响应正文读取卡住时取消也能释放解析队列", async () => {
  const entered = Promise.withResolvers<void>();
  const late = Promise.withResolvers<ArrayBuffer>();
  globalThis.fetch = (async src => src === "body" ? {
    ok: true, status: 206,
    arrayBuffer() { entered.resolve(); return late.promise; },
  } : response()) as typeof fetch;
  const controller = new AbortController();
  const job = analyzeVideoMetadata("body", 100, controller.signal);
  await entered.promise;
  const next = analyzeVideoMetadata("next", 100, new AbortController().signal);
  controller.abort();
  await expect(job).rejects.toMatchObject({ name: "AbortError" });
  expect(await next).toEqual(expected);
  late.resolve(new ArrayBuffer(8));
  await new Promise(resolve => setImmediate(resolve));
  expect(active).toBe(0);
  expect(maximumActive).toBe(1);
});

test("已取消的解析不进入队列，也不产生未处理的迟到错误", async () => {
  let requests = 0;
  globalThis.fetch = (async () => { requests++; return response(); }) as typeof fetch;
  const controller = new AbortController();
  controller.abort();
  await expect(analyzeVideoMetadata("cancelled", 100, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  await new Promise(resolve => setImmediate(resolve));
  expect(requests).toBe(0);
  expect(await analyzeVideoMetadata("next", 100, new AbortController().signal)).toEqual(expected);
});

const { parseMkvTrackMetadata } = await import("../src/lib/mkv-metadata");
function element(id: number[], payload: number[]) {
  // 测试容器头较小，使用一字节 EBML 长度编码。
  if (payload.length >= 127) throw new Error("测试元素过大");
  return [...id, 0x80 + payload.length, ...payload];
}
function mkvHeader({ duration = [0x01, 0xfd, 0x22, 0x8b], unknownSegment = true, docType = "matroska" }: {
  duration?: number[]; unknownSegment?: boolean; docType?: string;
} = {}) {
  const header = element([0x1a, 0x45, 0xdf, 0xa3], element([0x42, 0x82], [...new TextEncoder().encode(docType)]));
  const audio = element([0xae], element([0x83], [2]));
  const video = element([0xae], [
    ...element([0x83], [1]),
    ...(duration.length ? element([0x23, 0xe3, 0x83], duration) : []),
    ...element([0xe0], [...element([0xb0], [0x07, 0x80]), ...element([0xba], [0x04, 0x38])]),
  ]);
  const tracks = element([0x16, 0x54, 0xae, 0x6b], [...audio, ...video]);
  return Uint8Array.from([...header, ...(unknownSegment ? [0x18, 0x53, 0x80, 0x67, 0xff, ...tracks] : element([0x18, 0x53, 0x80, 0x67], tracks))]);
}

test("MKV 从 Tracks 读取第一个视频轨道的宽高和标称帧率", () => {
  // 33,366,667 ns 对应 30000/1001 fps。
  const expected = { width: 1920, height: 1080, frameRate: 29.97 };
  expect(parseMkvTrackMetadata(mkvHeader())).toEqual(expected);
  expect(parseMkvTrackMetadata(mkvHeader({ unknownSegment: false }))).toEqual(expected);
});
test("MKV 缺少帧时长、截断或不是 Matroska 时不猜测帧率", () => {
  expect(parseMkvTrackMetadata(mkvHeader({ duration: [] }))).toBeUndefined();
  expect(parseMkvTrackMetadata(mkvHeader({ duration: [0] }))).toBeUndefined();
  expect(parseMkvTrackMetadata(mkvHeader({ docType: "webm" }))).toBeUndefined();
  const valid = mkvHeader();
  for (let i = 0; i < valid.length; i++) expect(parseMkvTrackMetadata(valid.subarray(0, i))).toBeUndefined();
});

test("MKV 快速路径只读取 64 KiB，不进入 MediaInfo 队列", async () => {
  const fileSize = 512 * 1024 * 1024;
  const header = new Uint8Array(64 * 1024);
  header.set(mkvHeader());
  let requests = 0;
  globalThis.fetch = (async (_src, init) => {
    requests++;
    expect((init?.headers as Record<string, string>).Range).toBe("bytes=0-65535");
    return new Response(header, { status: 206, headers: { "Content-Range": `bytes 0-65535/${fileSize}` } });
  }) as typeof fetch;
  expect(await analyzeVideoMetadata("https://example.invalid/a.MKV?v=1", fileSize, new AbortController().signal)).toEqual({ width: 1920, height: 1080, frameRate: 29.97 });
  expect(requests).toBe(1);
});

test("MKV 缺少标称帧率时回退 MediaInfo", async () => {
  const fileSize = 1024 * 1024;
  const header = new Uint8Array(64 * 1024);
  header.set(mkvHeader({ duration: [] }));
  let requests = 0;
  globalThis.fetch = (async (_src, init) => {
    requests++;
    if (requests === 1) return new Response(header, { status: 206, headers: { "Content-Range": `bytes 0-65535/${fileSize}` } });
    expect((init?.headers as Record<string, string>).Range).toBe("bytes=0-7");
    return response();
  }) as typeof fetch;
  expect(await analyzeVideoMetadata("https://example.invalid/test.mkv", fileSize, new AbortController().signal)).toEqual(expected);
  expect(requests).toBe(2);
});

test("MKV 快速读取取消后不再回退 MediaInfo", async () => {
  const entered = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Response>();
  let requests = 0;
  globalThis.fetch = (async () => { requests++; entered.resolve(); return late.promise; }) as typeof fetch;
  const controller = new AbortController();
  const job = analyzeVideoMetadata("https://example.invalid/abort.mkv", 1024 * 1024, controller.signal);
  await entered.promise;
  controller.abort();
  await expect(job).rejects.toMatchObject({ name: "AbortError" });
  late.resolve(new Response(null, { status: 416 }));
  await new Promise(resolve => setImmediate(resolve));
  expect(requests).toBe(1);
});

test("MP4、M4V、MOV 独立画质优先读取容器，不依赖解码器或 MediaInfo", async () => {
  let creates = 0, disposes = 0, requests = 0;
  createSource = () => {
    creates++;
    return { getMetadata: async () => expected, dispose: () => { disposes++; } };
  };
  globalThis.fetch = (async () => { requests++; throw new Error("不应使用 MediaInfo"); }) as typeof fetch;
  for (const ext of ["mp4", "M4V", "mov"]) {
    expect(await analyzeVideoMetadata(`https://example.invalid/test.${ext}?v=1`, 1024 * 1024, new AbortController().signal)).toEqual(expected);
  }
  expect([creates, disposes, requests]).toEqual([3, 3, 0]);
});

test("MP4 容器无法确定帧率时释放资源并回退", async () => {
  let creates = 0, disposes = 0, requests = 0;
  createSource = () => {
    creates++;
    return { getMetadata: async () => { throw new Error("帧率不可靠"); }, dispose: () => { disposes++; } };
  };
  globalThis.fetch = (async () => { requests++; return response(); }) as typeof fetch;
  const url = "https://example.invalid/test.mp4";
  expect(await analyzeVideoMetadata(url, 100, new AbortController().signal)).toEqual(expected);
  expect([creates, disposes, requests]).toEqual([1, 1, 1]);
});

test("MP4 容器解析取消后不回退 MediaInfo，迟到结果释放资源", async () => {
  const entered = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<typeof expected>();
  let disposes = 0, requests = 0;
  createSource = () => ({ getMetadata: () => { entered.resolve(); return pending.promise; }, dispose: () => { disposes++; } });
  globalThis.fetch = (async () => { requests++; return response(); }) as typeof fetch;
  const controller = new AbortController();
  const job = analyzeVideoMetadata("https://example.invalid/cancel.mp4", 100, controller.signal);
  await entered.promise;
  controller.abort();
  await expect(job).rejects.toMatchObject({ name: "AbortError" });
  pending.resolve(expected);
  await new Promise(resolve => setImmediate(resolve));
  expect([disposes, requests]).toEqual([1, 0]);
});
