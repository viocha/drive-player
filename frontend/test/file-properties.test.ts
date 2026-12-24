import { expect, test } from "bun:test";
import { getFileProperties } from "../src/lib/file-properties";
import type { FileEntry } from "../bindings/drive-player";

const entry: FileEntry = {
  name: "视频.mp4", path: "/电影/视频.mp4", isDirectory: false,
  size: 1048576, modifiedAt: "2026-12-24T17:30:15+08:00", contentType: "video/mp4",
};

test("视频属性包含所在目录、文件大小和已有画质", () => {
  const properties = Object.fromEntries(getFileProperties(entry, "网盘 A", true, { width: 1920, height: 1080, frameRate: 29.97 }));
  expect(properties["名称"]).toBe("视频.mp4");
  expect(properties["所在目录"]).toBe("/电影");
  expect(properties["网盘"]).toBe("网盘 A");
  expect(properties["类型"]).toBe("视频文件");
  expect(properties["MIME 类型"]).toBe("video/mp4");
  expect(properties["大小"]).toBe("1.00 MB（1,048,576 B）");
  expect(properties["修改时间"]).toContain(":15");
  expect(properties["分辨率"]).toBe("1920 × 1080");
  expect(properties["帧率"]).toBe("29.97 fps");
});

test("目录不显示文件大小或画质，缺失的文件属性不伪造", () => {
  const directory = Object.fromEntries(getFileProperties({ ...entry, isDirectory: true, size: 0 }, "网盘 A", false));
  expect(directory["类型"]).toBe("文件夹");
  expect(Object.fromEntries(getFileProperties({ ...entry, path: "/视频.mp4" }, "网盘 A", true))["所在目录"]).toBe("/");
  expect(Object.fromEntries(getFileProperties({ ...entry, path: "/电影/系列/", isDirectory: true }, "网盘 A", false))["所在目录"]).toBe("/电影");
  expect(directory["大小"]).toBeUndefined();
  expect(directory["分辨率"]).toBeUndefined();
  const video = Object.fromEntries(getFileProperties({ ...entry, size: 0, contentType: "", modifiedAt: "" }, "网盘 A", true));
  expect(video["大小"]).toBe("—");
  expect(video["MIME 类型"]).toBe("—");
  expect(video["修改时间"]).toBe("—");
  expect(video["分辨率"]).toBe("未获取");
  expect(video["帧率"]).toBe("未获取");
});
