import type { VideoMediaMetadata } from "./video-metadata";

// 只解析 EBML 文件头和 Segment/Tracks，不读取 Cluster 中的编码帧。
const EBML = 0x1a45dfa3, SEGMENT = 0x18538067, TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae, TRACK_TYPE = 0x83, DEFAULT_DURATION = 0x23e383;
const VIDEO = 0xe0, PIXEL_WIDTH = 0xb0, PIXEL_HEIGHT = 0xba, DOC_TYPE = 0x4282;

type Element = { id: number; start: number; end: number | null };

function readVint(data: Uint8Array, offset: number, limit: number, id: boolean) {
  if (offset >= limit || !data[offset]) return;
  const first = data[offset];
  let marker = 128, length = 1;
  while (!(first & marker)) { marker >>= 1; length++; }
  if (length > (id ? 4 : 8) || offset + length > limit) return;
  let value = id ? first : first & (marker - 1);
  let unknown = !id && value === marker - 1;
  for (let i = 1; i < length; i++) {
    const byte = data[offset + i];
    unknown &&= byte === 255;
    value = value * 256 + byte;
  }
  if (!unknown && !Number.isSafeInteger(value)) return;
  return { value, length, unknown };
}

function readElement(data: Uint8Array, offset: number, limit: number): Element | undefined {
  const id = readVint(data, offset, limit, true);
  if (!id) return;
  const size = readVint(data, offset + id.length, limit, false);
  if (!size) return;
  const start = offset + id.length + size.length;
  const end = size.unknown ? null : start + size.value;
  if (end !== null && !Number.isSafeInteger(end)) return;
  return { id: id.value, start, end };
}

function* children(data: Uint8Array, start: number, end: number): Generator<Element> {
  for (let offset = start; offset < end;) {
    const element = readElement(data, offset, end);
    // 不能把截断或未知长度的子元素当成完整元数据。
    if (!element || element.end === null || element.end > end) return;
    yield element;
    offset = element.end;
  }
}

function uint(data: Uint8Array, element: Element | undefined) {
  if (!element || element.end === null || element.end <= element.start || element.end - element.start > 8) return 0;
  let value = 0;
  for (let i = element.start; i < element.end; i++) value = value * 256 + data[i];
  return Number.isSafeInteger(value) ? value : 0;
}

export function parseMkvTrackMetadata(data: Uint8Array): VideoMediaMetadata | undefined {
  const header = readElement(data, 0, data.length);
  if (!header || header.id !== EBML || header.end === null || header.end > data.length) return;
  const docType = Array.from(children(data, header.start, header.end)).find(element => element.id === DOC_TYPE);
  if (!docType || new TextDecoder().decode(data.subarray(docType.start, docType.end!)) !== "matroska") return;

  // Segment 可以超过当前读取范围，也允许未知长度。
  let segment: Element | undefined;
  for (let offset = header.end; offset < data.length;) {
    const element = readElement(data, offset, data.length);
    if (!element) return;
    if (element.id === SEGMENT) { segment = element; break; }
    if (element.end === null || element.end > data.length) return;
    offset = element.end;
  }
  if (!segment) return;
  const limit = Math.min(segment.end ?? data.length, data.length);
  let tracks: Element | undefined;
  for (const element of children(data, segment.start, limit)) {
    if (element.id === TRACKS) { tracks = element; break; }
    if (element.id === 0x1f43b675) break; // 避免扫描 Cluster。
  }
  if (!tracks) return;
  for (const entry of children(data, tracks.start, tracks.end!)) {
    if (entry.id !== TRACK_ENTRY) continue;
    const fields = Array.from(children(data, entry.start, entry.end!));
    if (uint(data, fields.find(field => field.id === TRACK_TYPE)) !== 1) continue;
    const duration = uint(data, fields.find(field => field.id === DEFAULT_DURATION));
    const video = fields.find(field => field.id === VIDEO);
    if (!duration || !video) return;
    const videoFields = Array.from(children(data, video.start, video.end!));
    const width = uint(data, videoFields.find(field => field.id === PIXEL_WIDTH));
    const height = uint(data, videoFields.find(field => field.id === PIXEL_HEIGHT));
    // DefaultDuration 是容器声明的每帧时长（纳秒），得到标称帧率，不是 VFR 实测平均帧率。
    const frameRate = Math.round(1e12 / duration) / 1000;
    if (width > 0 && height > 0 && frameRate > 0 && Number.isFinite(frameRate)) return { width, height, frameRate };
    return;
  }
}
