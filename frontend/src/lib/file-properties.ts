import type { FileEntry } from "../../bindings/drive-player";
import type { VideoMediaMetadata } from "./video-metadata";

export function formatSize(bytes: number) {
  if (!bytes) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const digits = unitIndex === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}

export function formatFrameRate(frameRate: number) {
  if (!Number.isFinite(frameRate) || frameRate <= 0) return "";
  const rounded = Math.round(frameRate * 1000) / 1000;
  return Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

export function formatDate(value: string, includeSeconds = false) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit" } : {}),
  }).format(date);
}

export function getFileProperties(entry: FileEntry, accountName: string, isVideo: boolean, metadata?: VideoMediaMetadata): [string, string][] {
  const path = entry.path.replace(/\/+$/, "");
  const directory = path.slice(0, path.lastIndexOf("/")) || "/";
  const rows: [string, string][] = [
    ["名称", entry.name],
    ["所在目录", directory],
    ["网盘", accountName || "—"],
    ["类型", entry.isDirectory ? "文件夹" : isVideo ? "视频文件" : "文件"],
  ];
  if (!entry.isDirectory) {
    rows.push(["MIME 类型", entry.contentType || "—"]);
    // WebDAV 未提供 Content-Length 时现有 FileEntry 也会返回 0，不能视为已知大小。
    const size = entry.size > 0
      ? entry.size < 1024 ? formatSize(entry.size) : `${formatSize(entry.size)}（${entry.size.toLocaleString("zh-CN")} B）`
      : "—";
    rows.push(["大小", size]);
  }
  rows.push(["修改时间", formatDate(entry.modifiedAt, true)]);
  if (!entry.isDirectory && isVideo) {
    const resolution = metadata && metadata.width > 0 && metadata.height > 0
      ? `${metadata.width} × ${metadata.height}` : "未获取";
    const frameRate = metadata ? formatFrameRate(metadata.frameRate) : "";
    rows.push(["分辨率", resolution], ["帧率", frameRate ? `${frameRate} fps` : "未获取"]);
  }
  return rows;
}
