package main

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const maxVideoSnapshotPayloadBytes = 128 * 1024 * 1024

type VideoSnapshot struct {
	Position          float64 `json:"position"`
	RequestedPosition float64 `json:"requestedPosition"`
	URL               string  `json:"url"`
}

type VideoSnapshotCacheStats struct {
	Count         int   `json:"count"`
	TotalBytes    int64 `json:"totalBytes"`
	CoverCount    int   `json:"coverCount"`
	CoverBytes    int64 `json:"coverBytes"`
	SnapshotCount int   `json:"snapshotCount"`
	SnapshotBytes int64 `json:"snapshotBytes"`
}

type VideoSnapshotCache struct {
	mu               sync.Mutex
	dir              string
	coverMaxBytes    int64
	snapshotMaxBytes int64
}

type videoSnapshotFile struct {
	path    string
	name    string
	size    int64
	modTime time.Time
}

type videoSnapshotEntry struct {
	Position          float64
	RequestedPosition float64
	FileName          string
}

func NewVideoSnapshotCache(dir string, coverMaxBytes, snapshotMaxBytes int64) (*VideoSnapshotCache, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create video snapshot cache directory: %w", err)
	}
	if err := migrateVideoSnapshotNames(dir); err != nil {
		return nil, err
	}
	cache := &VideoSnapshotCache{dir: dir, coverMaxBytes: coverMaxBytes, snapshotMaxBytes: snapshotMaxBytes}
	cache.mu.Lock()
	_, err := cache.pruneLocked()
	cache.mu.Unlock()
	if err != nil {
		return nil, err
	}
	return cache, nil
}

func (c *VideoSnapshotCache) SetCoverLimits(maxBytes int64) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.coverMaxBytes = maxBytes
	_, err := c.pruneLocked()
	return err
}

func (c *VideoSnapshotCache) SetSnapshotLimits(maxBytes int64) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.snapshotMaxBytes = maxBytes
	_, err := c.pruneLocked()
	return err
}

func (c *VideoSnapshotCache) GetSeries(key string) ([]videoSnapshotEntry, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	entries, err := os.ReadDir(c.dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read video snapshot cache directory: %w", err)
	}

	prefix := key + "--"
	result := make([]videoSnapshotEntry, 0, 10)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasPrefix(entry.Name(), prefix) || !isVideoSnapshotCacheFile(entry.Name()) {
			continue
		}
		requested, position, ok := videoSnapshotPosition(entry.Name(), prefix)
		if !ok {
			continue
		}
		result = append(result, videoSnapshotEntry{
			Position: position, RequestedPosition: requested, FileName: entry.Name(),
		})
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Position < result[j].Position })
	return result, nil
}

func (c *VideoSnapshotCache) Save(key string, requestedPosition, position float64, dataURL string) (VideoSnapshotCacheStats, error) {
	if math.IsNaN(position) || math.IsInf(position, 0) || position < 0 || math.IsNaN(requestedPosition) || math.IsInf(requestedPosition, 0) || requestedPosition < 0 {
		return VideoSnapshotCacheStats{}, errors.New("invalid video snapshot position")
	}
	data, err := decodeVideoSnapshotDataURL(dataURL)
	if err != nil {
		return VideoSnapshotCacheStats{}, err
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if err := os.MkdirAll(c.dir, 0o700); err != nil {
		return VideoSnapshotCacheStats{}, fmt.Errorf("create video snapshot cache directory: %w", err)
	}

	prefix := fmt.Sprintf("%s--%012d--", key, int64(math.Round(requestedPosition*1000)))
	fileName := fmt.Sprintf("%s%012d.png", prefix, int64(math.Round(position*1000)))
	if _, err := c.saveImageLocked(fileName, data); err != nil {
		return VideoSnapshotCacheStats{}, err
	}
	entries, err := os.ReadDir(c.dir)
	if err != nil {
		return VideoSnapshotCacheStats{}, err
	}
	for _, entry := range entries {
		if !entry.IsDir() && entry.Name() != fileName && strings.HasPrefix(entry.Name(), prefix) && strings.HasSuffix(entry.Name(), ".png") {
			if err := os.Remove(filepath.Join(c.dir, entry.Name())); err != nil {
				return VideoSnapshotCacheStats{}, err
			}
		}
	}
	return c.pruneLocked()
}

func (c *VideoSnapshotCache) saveImageLocked(fileName string, data []byte) (VideoSnapshotCacheStats, error) {
	baseName := strings.TrimSuffix(fileName, filepath.Ext(fileName))
	finalPath := filepath.Join(c.dir, fileName)
	tmp, err := os.CreateTemp(c.dir, baseName+"-*.tmp")
	if err != nil {
		return VideoSnapshotCacheStats{}, fmt.Errorf("create video snapshot temp file: %w", err)
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return VideoSnapshotCacheStats{}, fmt.Errorf("set video snapshot permissions: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return VideoSnapshotCacheStats{}, fmt.Errorf("write video snapshot: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return VideoSnapshotCacheStats{}, fmt.Errorf("close video snapshot: %w", err)
	}
	_ = os.Remove(finalPath)
	if err := os.Rename(tmpPath, finalPath); err != nil {
		return VideoSnapshotCacheStats{}, fmt.Errorf("save video snapshot: %w", err)
	}
	now := time.Now()
	_ = os.Chtimes(finalPath, now, now)
	return c.pruneLocked()
}

// 封面和关键帧共用存储目录，但分别执行容量限制。
func (c *VideoSnapshotCache) SaveCover(key, dataURL string) (VideoSnapshotCacheStats, error) {
	mimeType, data, err := decodeThumbnailDataURL(dataURL)
	if err != nil {
		return VideoSnapshotCacheStats{}, err
	}
	ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}[mimeType]
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := os.MkdirAll(c.dir, 0o700); err != nil {
		return VideoSnapshotCacheStats{}, err
	}
	stats, err := c.saveImageLocked(key+"--cover"+ext, data)
	if err != nil {
		return stats, err
	}
	for _, other := range []string{".png", ".jpg", ".webp"} {
		if other != ext {
			_ = os.Remove(filepath.Join(c.dir, key+"--cover"+other))
		}
	}
	return c.pruneLocked()
}

func (c *VideoSnapshotCache) GetCover(key string) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ext := range []string{".webp", ".jpg", ".png"} {
		name := key + "--cover" + ext
		_, err := os.Stat(filepath.Join(c.dir, name))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		return name, nil
	}
	return "", nil
}

func (c *VideoSnapshotCache) ClearSeries(key string) (VideoSnapshotCacheStats, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entries, err := os.ReadDir(c.dir)
	if errors.Is(err, os.ErrNotExist) {
		return VideoSnapshotCacheStats{}, nil
	}
	if err != nil {
		return VideoSnapshotCacheStats{}, fmt.Errorf("read video snapshot cache directory: %w", err)
	}
	prefix := key + "--"
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasPrefix(entry.Name(), prefix) || !isVideoSnapshotCacheFile(entry.Name()) {
			continue
		}
		if err := os.Remove(filepath.Join(c.dir, entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
			return VideoSnapshotCacheStats{}, fmt.Errorf("remove video snapshot: %w", err)
		}
	}
	return c.pruneLocked()
}

func (c *VideoSnapshotCache) Stats() (VideoSnapshotCacheStats, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.pruneLocked()
}

func (c *VideoSnapshotCache) Clear() (VideoSnapshotCacheStats, error) {
	return c.clearMatching(func(string) bool { return true })
}

func (c *VideoSnapshotCache) ClearCovers() (VideoSnapshotCacheStats, error) {
	return c.clearMatching(isVideoCoverCacheFile)
}

func (c *VideoSnapshotCache) ClearSnapshots() (VideoSnapshotCacheStats, error) {
	return c.clearMatching(func(name string) bool { return !isVideoCoverCacheFile(name) })
}

func (c *VideoSnapshotCache) clearMatching(match func(string) bool) (VideoSnapshotCacheStats, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entries, err := os.ReadDir(c.dir)
	if errors.Is(err, os.ErrNotExist) {
		return VideoSnapshotCacheStats{}, nil
	}
	if err != nil {
		return VideoSnapshotCacheStats{}, fmt.Errorf("read video snapshot cache directory: %w", err)
	}
	for _, entry := range entries {
		if entry.IsDir() || !isVideoSnapshotCacheFile(entry.Name()) || !match(entry.Name()) {
			continue
		}
		if err := os.Remove(filepath.Join(c.dir, entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
			return VideoSnapshotCacheStats{}, fmt.Errorf("remove video snapshot cache file: %w", err)
		}
	}
	return c.pruneLocked()
}

func (c *VideoSnapshotCache) pruneLocked() (VideoSnapshotCacheStats, error) {
	files, err := c.listFilesLocked()
	if err != nil {
		return VideoSnapshotCacheStats{}, err
	}
	var covers, snapshots []videoSnapshotFile
	for _, file := range files {
		if isVideoCoverCacheFile(file.name) {
			covers = append(covers, file)
		} else {
			snapshots = append(snapshots, file)
		}
	}
	coverCount, coverBytes, err := pruneVideoImageFiles(covers, c.coverMaxBytes)
	if err != nil {
		return VideoSnapshotCacheStats{}, err
	}
	snapshotCount, snapshotBytes, err := pruneVideoImageFiles(snapshots, c.snapshotMaxBytes)
	if err != nil {
		return VideoSnapshotCacheStats{}, err
	}
	return VideoSnapshotCacheStats{
		Count: coverCount + snapshotCount, TotalBytes: coverBytes + snapshotBytes,
		CoverCount: coverCount, CoverBytes: coverBytes,
		SnapshotCount: snapshotCount, SnapshotBytes: snapshotBytes,
	}, nil
}

func pruneVideoImageFiles(files []videoSnapshotFile, maxBytes int64) (int, int64, error) {
	kept := files[:0]
	var total int64
	for _, file := range files {
		kept = append(kept, file)
		total += file.size
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].modTime.Before(kept[j].modTime) })
	for maxBytes > 0 && total > maxBytes && len(kept) > 0 {
		oldest := kept[0]
		if err := os.Remove(oldest.path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return 0, 0, err
		}
		total -= oldest.size
		kept = kept[1:]
	}
	return len(kept), total, nil
}

func (c *VideoSnapshotCache) listFilesLocked() ([]videoSnapshotFile, error) {
	entries, err := os.ReadDir(c.dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read video snapshot cache directory: %w", err)
	}
	files := make([]videoSnapshotFile, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !isVideoSnapshotCacheFile(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		files = append(files, videoSnapshotFile{
			path:    filepath.Join(c.dir, entry.Name()),
			name:    entry.Name(),
			size:    info.Size(),
			modTime: info.ModTime(),
		})
	}
	return files, nil
}

func decodeVideoSnapshotDataURL(value string) ([]byte, error) {
	header, payload, ok := strings.Cut(value, ",")
	if !ok || header != "data:image/png;base64" {
		return nil, errors.New("video snapshot must be a PNG data URL")
	}
	data, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		return nil, errors.New("invalid video snapshot base64 data")
	}
	if len(data) == 0 {
		return nil, errors.New("video snapshot is empty")
	}
	if len(data) > maxVideoSnapshotPayloadBytes {
		return nil, fmt.Errorf("video snapshot exceeds %d bytes", maxVideoSnapshotPayloadBytes)
	}
	return data, nil
}

func isVideoCoverCacheFile(name string) bool {
	ext := filepath.Ext(name)
	return strings.HasSuffix(strings.TrimSuffix(name, ext), "--cover")
}

func isVideoSnapshotCacheFile(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	return strings.Contains(name, "--") && (ext == ".png" || ((ext == ".jpg" || ext == ".webp") && strings.HasSuffix(strings.TrimSuffix(name, ext), "--cover")))
}

func videoSnapshotPosition(name, prefix string) (float64, float64, bool) {
	base := strings.TrimSuffix(name, filepath.Ext(name))
	value := strings.TrimPrefix(base, prefix)
	if value == base || value == "" {
		return 0, 0, false
	}
	parts := strings.Split(value, "--")
	if len(parts) != 2 {
		return 0, 0, false
	}
	requested, requestedErr := strconv.ParseInt(parts[0], 10, 64)
	millis, err := strconv.ParseInt(parts[1], 10, 64)
	if requestedErr != nil || requested < 0 || err != nil || millis < 0 {
		return 0, 0, false
	}
	return float64(requested) / 1000, float64(millis) / 1000, true
}

// 启动时一次性为单时间戳缓存补齐目标时间，图片内容和修改时间保持原值。
func migrateVideoSnapshotNames(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".png") {
			continue
		}
		base := strings.TrimSuffix(entry.Name(), ".png")
		parts := strings.Split(base, "--")
		if len(parts) != 2 {
			continue
		}
		if value, err := strconv.ParseInt(parts[1], 10, 64); err != nil || value < 0 {
			continue
		}
		target := filepath.Join(dir, base+"--"+parts[1]+".png")
		source := filepath.Join(dir, entry.Name())
		if _, err := os.Stat(target); err == nil {
			if err := os.Remove(source); err != nil {
				return err
			}
		} else if errors.Is(err, os.ErrNotExist) {
			if err := os.Rename(source, target); err != nil {
				return err
			}
		} else {
			return err
		}
	}
	return nil
}

func videoSnapshotCacheKey(accountKey, remotePath, modifiedAt string) string {
	source := strings.Join([]string{strings.TrimSpace(accountKey), normalizeRemotePath(remotePath), strings.TrimSpace(modifiedAt)}, "\n")
	return fmt.Sprintf("%x", sha256.Sum256([]byte(source)))
}
