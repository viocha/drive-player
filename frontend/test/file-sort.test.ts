import { expect, test } from "bun:test";
import type { FileEntry } from "../bindings/drive-player";
import { normalizeFileSort, sortFileEntries, type FileSort } from "../src/lib/file-sort";

const entry = (name: string, size: number, modifiedAt: string, isDirectory = false): FileEntry =>
  ({name, path: "/" + name, size, modifiedAt, isDirectory, contentType: ""});
const entries = [
  entry("video10.mp4", 20, "2025-01-03T00:00:00+08:00"),
  entry("Z目录", 0, "", true),
  entry("video2.mp4", 80, "2025-01-01T00:00:00Z"),
  entry("A目录", 0, "2025-01-02T00:00:00Z", true),
  entry("video3.mp4", 0, ""),
];
const names = (sort: FileSort) => sortFileEntries(entries, sort).map(e => e.name);

test("名称自然排序，文件夹始终在文件前，原始缓存不变", () => {
  expect(names("name-asc")).toEqual(["A目录","Z目录","video2.mp4","video3.mp4","video10.mp4"]);
  expect(names("name-desc")).toEqual(["Z目录","A目录","video10.mp4","video3.mp4","video2.mp4"]);
  expect(entries[0].name).toBe("video10.mp4");
  expect(sortFileEntries(entries,"name-asc")[0]).toBe(entries[3]);
});
test("大小按实际字节排序，未知大小始终在同类末尾", () => {
  expect(names("size-asc")).toEqual(["A目录","Z目录","video10.mp4","video2.mp4","video3.mp4"]);
  expect(names("size-desc")).toEqual(["A目录","Z目录","video2.mp4","video10.mp4","video3.mp4"]);
});
test("时间按实际时间戳排序，未知时间置末", () => {
  expect(names("modifiedAt-asc")).toEqual(["A目录","Z目录","video2.mp4","video10.mp4","video3.mp4"]);
  expect(names("modifiedAt-desc")).toEqual(["A目录","Z目录","video10.mp4","video2.mp4","video3.mp4"]);
  const same = [entry("late",1,"2025-01-01T01:00:00Z"), entry("early",1,"2025-01-01T08:00:00+08:00")];
  expect(sortFileEntries(same,"modifiedAt-asc").map(e=>e.name)).toEqual(["early","late"]);
});
test("无效设置回到默认名称升序", () => {
  expect(normalizeFileSort("bad")).toBe("name-asc");
  expect(normalizeFileSort(undefined)).toBe("name-asc");
});
