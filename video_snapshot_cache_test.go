package main

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestVideoImageCacheLimitsAreIndependent(t *testing.T) {
	dir := t.TempDir()
	_, data, err := decodeThumbnailDataURL(tinyThumbnailDataURL)
	if err != nil {
		t.Fatal(err)
	}
	limit := int64(len(data))
	cache, err := NewVideoSnapshotCache(dir, limit, limit)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cache.SaveCover("cover-key", tinyThumbnailDataURL); err != nil {
		t.Fatal(err)
	}
	cover, _ := cache.GetCover("cover-key")
	old := time.Now().Add(-400 * 24 * time.Hour)
	if err := os.Chtimes(filepath.Join(dir, cover), old, old); err != nil {
		t.Fatal(err)
	}
	for _, pos := range []float64{10, 20} {
		if _, err := cache.Save("video-key", pos, pos, tinyThumbnailDataURL); err != nil {
			t.Fatal(err)
		}
	}
	stats, err := cache.Stats()
	if err != nil || stats.CoverCount != 1 || stats.SnapshotCount != 1 || stats.TotalBytes != int64(2*len(data)) {
		t.Fatalf("关键帧淘汰不得影响封面: %+v %v", stats, err)
	}
	series, err := cache.GetSeries("video-key")
	if err != nil || len(series) != 1 || series[0].Position != 20 {
		t.Fatalf("应淘汰旧截图: %+v %v", series, err)
	}
	if _, err := cache.SaveCover("new-cover", tinyThumbnailDataURL); err != nil {
		t.Fatal(err)
	}
	if name, _ := cache.GetCover("cover-key"); name != "" {
		t.Fatal("应淘汰旧封面")
	}
	if series, err := cache.GetSeries("video-key"); err != nil || len(series) != 1 {
		t.Fatalf("封面淘汰不得影响截图: %+v %v", series, err)
	}
	name, _ := cache.GetCover("new-cover")
	if err := os.Chtimes(filepath.Join(dir, name), old, old); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(filepath.Join(dir, series[0].FileName), old, old); err != nil {
		t.Fatal(err)
	}
	stats, err = cache.Stats()
	if err != nil || stats.CoverCount != 1 || stats.SnapshotCount != 1 {
		t.Fatalf("历史图像不得按时间淘汰: %+v %v", stats, err)
	}
	// 容量调整同样只淘汰各自类型。
	if err := cache.SetSnapshotLimits(limit - 1); err != nil {
		t.Fatal(err)
	}
	stats, err = cache.Stats()
	if err != nil || stats.CoverCount != 1 || stats.SnapshotCount != 0 {
		t.Fatalf("截图限额不得影响封面: %+v %v", stats, err)
	}
	if err := cache.SetCoverLimits(limit - 1); err != nil {
		t.Fatal(err)
	}
	stats, err = cache.Stats()
	if err != nil || stats.Count != 0 {
		t.Fatalf("封面超限应淘汰: %+v %v", stats, err)
	}
}

func TestVideoSnapshotCacheSeriesAndClear(t *testing.T) {
	cache, err := NewVideoSnapshotCache(t.TempDir(), 1024*1024, 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	pngData := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4}
	dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngData)

	if _, err := cache.Save("video-a", 10.25, 10.25, dataURL); err != nil {
		t.Fatal(err)
	}
	if _, err := cache.Save("video-a", 20.5, 20.5, dataURL); err != nil {
		t.Fatal(err)
	}
	if _, err := cache.Save("video-b", 5, 5, dataURL); err != nil {
		t.Fatal(err)
	}

	series, err := cache.GetSeries("video-a")
	if err != nil {
		t.Fatal(err)
	}
	if len(series) != 2 || series[0].Position != 10.25 || series[1].Position != 20.5 {
		t.Fatalf("unexpected series: %#v", series)
	}
	if series[0].FileName == "" || series[1].FileName == "" {
		t.Fatalf("expected snapshot filenames, got %#v", series)
	}

	stats, err := cache.ClearSeries("video-a")
	if err != nil {
		t.Fatal(err)
	}
	if stats.Count != 1 {
		t.Fatalf("expected one snapshot after series clear, got %#v", stats)
	}
	stats, err = cache.Clear()
	if err != nil {
		t.Fatal(err)
	}
	if stats.Count != 0 || stats.TotalBytes != 0 {
		t.Fatalf("expected empty cache, got %#v", stats)
	}
}

func TestVideoSnapshotCacheStoresRequestedAndActualPosition(t *testing.T) {
	cache, err := NewVideoSnapshotCache(t.TempDir(), 1024*1024, 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cache.Save("video", 10, 8, tinyThumbnailDataURL); err != nil {
		t.Fatal(err)
	}
	if _, err := cache.Save("video", 10, 12, tinyThumbnailDataURL); err != nil {
		t.Fatal(err)
	}
	series, err := cache.GetSeries("video")
	if err != nil || len(series) != 1 || series[0].RequestedPosition != 10 || series[0].Position != 12 {
		t.Fatalf("目标时间应保持稳定，并替换实际取帧位置: %+v %v", series, err)
	}
	stats, err := cache.Stats()
	if err != nil || stats.Count != 1 {
		t.Fatalf("同一目标只能保留一张截图: %+v %v", stats, err)
	}
}

func TestVideoSnapshotCacheMigratesSingleTimestampOnce(t *testing.T) {
	dir := t.TempDir()
	oldPath := filepath.Join(dir, "video--000000010250.png")
	if err := os.WriteFile(oldPath, []byte("image"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(oldPath, time.Now().Add(-time.Hour), time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(oldPath)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		cache, err := NewVideoSnapshotCache(dir, 1024*1024, 1024*1024)
		if err != nil {
			t.Fatal(err)
		}
		series, err := cache.GetSeries("video")
		if err != nil || len(series) != 1 || series[0].Position != 10.25 || series[0].RequestedPosition != 10.25 {
			t.Fatalf("单时间戳迁移结果错误: %+v %v", series, err)
		}
		after, err := os.Stat(filepath.Join(dir, series[0].FileName))
		if err != nil || !after.ModTime().Equal(before.ModTime()) {
			t.Fatalf("迁移应保留修改时间: %v", err)
		}
	}
	if _, err := os.Stat(oldPath); !os.IsNotExist(err) {
		t.Fatalf("迁移应完成文件重命名: %v", err)
	}
}

func TestVideoImageCacheReportsAndClearsCategoriesIndependently(t *testing.T) {
	cache, err := NewVideoSnapshotCache(t.TempDir(), 1024*1024, 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cache.SaveCover("cover", tinyThumbnailDataURL); err != nil {
		t.Fatal(err)
	}
	if _, err := cache.Save("video", 10, 10, tinyThumbnailDataURL); err != nil {
		t.Fatal(err)
	}
	if _, err := cache.Save("video", 20, 20, tinyThumbnailDataURL); err != nil {
		t.Fatal(err)
	}
	stats, err := cache.Stats()
	if err != nil || stats.Count != 3 || stats.CoverCount != 1 || stats.SnapshotCount != 2 || stats.CoverBytes+stats.SnapshotBytes != stats.TotalBytes || stats.CoverBytes <= 0 || stats.SnapshotBytes <= 0 {
		t.Fatalf("分类统计错误: %+v %v", stats, err)
	}
	stats, err = cache.ClearCovers()
	if err != nil || stats.CoverCount != 0 || stats.SnapshotCount != 2 || stats.Count != 2 {
		t.Fatalf("清空封面不应删除截图: %+v %v", stats, err)
	}
	if _, err := cache.SaveCover("cover", tinyThumbnailDataURL); err != nil {
		t.Fatal(err)
	}
	stats, err = cache.ClearSnapshots()
	if err != nil || stats.CoverCount != 1 || stats.SnapshotCount != 0 || stats.Count != 1 {
		t.Fatalf("清空截图不应删除封面: %+v %v", stats, err)
	}
	if name, err := cache.GetCover("cover"); err != nil || name == "" {
		t.Fatalf("封面不应被删除: %q %v", name, err)
	}
}
