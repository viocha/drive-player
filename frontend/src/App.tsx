import { FormEvent, Fragment, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPlayer } from "@videojs/react";
import { Video } from "@videojs/react/video";
import {
  ArrowLeft,
  ArrowRight,
  Activity,
  CircleAlert,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { System } from "@wailsio/runtime";
import { AppService } from "../bindings/drive-player";
import type {
  AppState,
  FileEntry,
  PlaybackProgressStats,
  VideoMetadataCacheStats,
  VideoSnapshot,
  VideoSnapshotCacheStats,
  WebDAVAccountState,
} from "../bindings/drive-player";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Toaster, toast } from "@/components/ui/toast";
import { DRIVE_VIDEO_CONTROLS_ACTIVITY_EVENT, DriveVideoSkin } from "@/components/drive-video-skin";
import { analyzeVideoMetadata, type VideoMediaMetadata } from "@/lib/video-metadata";
import { cn } from "@/lib/utils";
import { reconcileDirectoryEntries } from "@/lib/directory-refresh";
import { normalizeFileSort, sortFileEntries, type FileSort } from "@/lib/file-sort";
import { DirectoryHeader } from "@/components/directory-header";
import { loadDirectoryVideoPreviews, prepareCachedDirectoryPreviews, type CachedVideoPreview } from "@/lib/directory-video-previews";
import { withCancellableRequest, withTimeout } from "@/lib/abortable-task";
import { driveVideoFeatures } from "@/lib/video-features";
import { VIDEO_SEEK_COMPLETE_EVENT, videoSeekControllers } from "@/lib/video-seeking";
import { waitForInitialPlaybackMotion } from "@/lib/initial-playback-motion";
import { formatPlayerTime } from "@/lib/player-time";
import { FullscreenHUD, type FullscreenHUDHandle } from "@/components/fullscreen-hud";
import { VideoDataCacheSettings } from "@/components/video-data-cache-settings";
import { TitleLinesSettings } from "@/components/title-lines-settings";
import { TruncatedName } from "@/components/truncated-name";
import { VideoCover, VideoCoverPreview, type VideoCoverPreviewHandle } from "@/components/video-cover";
import { FileActionsMenu } from "@/components/file-actions-menu";
import { FileActionDialog, type FileAction, type FileMutationAction, type FileActionDialogHandle } from "@/components/file-action-dialog";
import { formatSize, formatFrameRate, formatDate, getFileProperties } from "@/lib/file-properties";
import { captureVideoThumbnail, extractVideoSnapshots } from "@/lib/video-snapshots";

const { Player } = createPlayer({ features: driveVideoFeatures });

function AccountActionsMenu({ onEdit, onDelete }: { onEdit: () => void; onDelete: () => void }) {
  const pendingAction = useRef<(() => void) | null>(null);
  return (
    <DropdownMenu onOpenChangeComplete={(open) => {
      if (open) return;
      const action = pendingAction.current;
      pendingAction.current = null;
      action?.();
    }}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="账户操作"><MoreHorizontal /></Button>} />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => { pendingAction.current = onEdit; }}><Pencil />编辑</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => { pendingAction.current = onDelete; }}><Trash2 />删除</DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
const GESTURE_ACTIVATION_DISTANCE = 8;
const GESTURE_SEEK_DISTANCE_PX = 1;

function removeGestureActivationDistance(delta: number) {
  return Math.sign(delta) * Math.max(0, Math.abs(delta) - GESTURE_ACTIVATION_DISTANCE);
}

const VIDEO_EXTENSIONS = new Set([
  "mp4",
  "m4v",
  "mov",
  "webm",
  "ogv",
  "ogg",
  "mkv",
  "avi",
  "wmv",
  "flv",
  "ts",
  "m2ts",
]);

const DIRECTORY_CACHE_SETTINGS_KEY = "drive-player.directory-cache-settings";
const LAST_DIRECTORY_PATH_KEY_PREFIX = "drive-player.last-directory-path.";
const DEFAULT_DIRECTORY_CACHE_TTL_MINUTES = 60;
const DEFAULT_DIRECTORY_CACHE_MAX_SIZE_MB = 16;
const DIRECTORY_SCROLL_POSITION_CACHE_LIMIT = 1000;
const DIRECTORY_HISTORY_LIMIT = 1000;
const MIN_DIRECTORY_CACHE_TTL_MINUTES = 1;
const MAX_DIRECTORY_CACHE_TTL_MINUTES = 1440;
const MIN_DIRECTORY_CACHE_MAX_SIZE_MB = 1;
const MAX_DIRECTORY_CACHE_MAX_SIZE_MB = 1024;

type ActiveVideo = {
  size: number;
  name: string;
  path: string;
  modifiedAt: string;
  url: string;
  resumePosition: number;
};

type DirectoryCacheSettings = {
  ttlMinutes: number;
  maxSizeMB: number;
};

type DirectoryCacheStats = {
  count: number;
  totalEntries: number;
  totalBytes: number;
};

type AccountBrowseStats = {
  directoryCache: DirectoryCacheStats;
  scrollPositions: number;
  backHistory: number;
  forwardHistory: number;
};

type DirectoryCacheItem = {
  entries: FileEntry[];
  cachedAt: number;
  lastAccess: number;
  sizeBytes: number;
};

type WebDAVAccountID = string;

type AccountBrowseSession = {
  currentPath: string;
  entries: FileEntry[];
  thumbnailImages: Record<string, string>;
  videoMetadataByPath: Record<string, VideoMediaMetadata>;
  directoryCache: Map<string, DirectoryCacheItem>;
  scrollPositions: Map<string, number>;
  backHistory: string[];
  forwardHistory: string[];
};

function createAccountBrowseSession(currentPath = "/"): AccountBrowseSession {
  return {
    currentPath,
    entries: [],
    thumbnailImages: {},
    videoMetadataByPath: {},
    directoryCache: new Map(),
    scrollPositions: new Map(),
    backHistory: [],
    forwardHistory: [],
  };
}

function loadLastDirectoryPath(accountID: WebDAVAccountID): string {
  try {
    const value = window.localStorage.getItem(`${LAST_DIRECTORY_PATH_KEY_PREFIX}${accountID}`);
    return value ? normalizePath(value) : "/";
  } catch {
    return "/";
  }
}

function saveLastDirectoryPath(accountID: WebDAVAccountID, remotePath: string): void {
  try {
    window.localStorage.setItem(`${LAST_DIRECTORY_PATH_KEY_PREFIX}${accountID}`, normalizePath(remotePath));
  } catch {
    // Browsing still works when local storage is unavailable.
  }
}

function clearLastDirectoryPath(accountID: WebDAVAccountID): void {
  try {
    window.localStorage.removeItem(`${LAST_DIRECTORY_PATH_KEY_PREFIX}${accountID}`);
  } catch {
    // Nothing else needs to be cleaned up when local storage is unavailable.
  }
}

function loadDirectoryCacheSettings(): DirectoryCacheSettings {
  try {
    const raw = window.localStorage.getItem(DIRECTORY_CACHE_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DirectoryCacheSettings>;
      const ttlMinutes = Number(parsed.ttlMinutes);
      const maxSizeMB = Number(parsed.maxSizeMB);
      if (
        Number.isInteger(ttlMinutes) &&
        ttlMinutes >= MIN_DIRECTORY_CACHE_TTL_MINUTES &&
        ttlMinutes <= MAX_DIRECTORY_CACHE_TTL_MINUTES &&
        Number.isInteger(maxSizeMB) &&
        maxSizeMB >= MIN_DIRECTORY_CACHE_MAX_SIZE_MB &&
        maxSizeMB <= MAX_DIRECTORY_CACHE_MAX_SIZE_MB
      ) {
        return { ttlMinutes, maxSizeMB };
      }
    }
  } catch {
    // Fall back to defaults when local storage is unavailable or malformed.
  }
  return {
    ttlMinutes: DEFAULT_DIRECTORY_CACHE_TTL_MINUTES,
    maxSizeMB: DEFAULT_DIRECTORY_CACHE_MAX_SIZE_MB,
  };
}

function estimateDirectoryCacheSize(remotePath: string, entries: FileEntry[]) {
  let bytes = remotePath.length * 2 + 96;
  for (const entry of entries) {
    bytes += 96;
    bytes += (entry.name.length + entry.path.length + entry.modifiedAt.length + entry.contentType.length) * 2;
  }
  return bytes;
}

function directoryCacheStatsFor(cache: Map<string, DirectoryCacheItem>): DirectoryCacheStats {
  let totalEntries = 0;
  let totalBytes = 0;
  for (const item of cache.values()) {
    totalEntries += item.entries.length;
    totalBytes += item.sizeBytes;
  }
  return { count: cache.size, totalEntries, totalBytes };
}

function pruneDirectoryCache(
  cache: Map<string, DirectoryCacheItem>,
  settings: DirectoryCacheSettings,
  now = Date.now(),
) {
  const ttlMs = settings.ttlMinutes * 60 * 1000;
  for (const [remotePath, item] of cache) {
    if (now - item.cachedAt >= ttlMs) cache.delete(remotePath);
  }

  const maxBytes = settings.maxSizeMB * 1024 * 1024;
  let stats = directoryCacheStatsFor(cache);
  while (stats.totalBytes > maxBytes && cache.size > 0) {
    let oldestPath: string | null = null;
    let oldestAccess = Number.POSITIVE_INFINITY;
    for (const [remotePath, item] of cache) {
      if (item.lastAccess < oldestAccess) {
        oldestPath = remotePath;
        oldestAccess = item.lastAccess;
      }
    }
    if (oldestPath === null) break;
    cache.delete(oldestPath);
    stats = directoryCacheStatsFor(cache);
  }
  return stats;
}

type PlayerSidebarTab = "snapshots" | "videos";

function VideoSnapshotPane({
  twoColumns = false,
  snapshots,
  loading,
  extracting,
  completedCount,
  plannedCount,
  onExtract,
  onStop,
  onJump,
}: {
  twoColumns?: boolean;
  snapshots: VideoSnapshot[];
  loading: boolean;
  extracting: boolean;
  completedCount: number;
  plannedCount: number;
  onExtract: (refreshAll: boolean) => void;
  onStop: () => void;
  onJump: (position: number) => void;
}) {
  const canExtract = !loading && plannedCount > 0;
  const extractionComplete = plannedCount > 0 && completedCount >= plannedCount;
  const visibleSnapshots = [...new Map(snapshots.map(snapshot => [snapshot.position, snapshot])).values()];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border p-3">
        <div className="min-w-0">
          <div className="text-sm font-medium">关键帧截图</div>
          {(loading || extracting || visibleSnapshots.length > 0) && (
            <div className="mt-0.5 text-xs text-muted-foreground">
              {loading
                ? "正在读取缓存"
                : extracting
                  ? `正在提取 ${completedCount}/${plannedCount}`
                  : `已缓存 ${visibleSnapshots.length} 张`}
            </div>
          )}
        </div>
        {(extracting || canExtract) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={extracting ? onStop : () => onExtract(extractionComplete)}
          >
            {extracting ? <Square /> : <Play />}
            {extracting ? "中断提取" : extractionComplete ? "重新获取" : snapshots.length > 0 ? "补全截图" : "提取截图"}
          </Button>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-content]]:flex [&_[data-slot=scroll-area-content]]:flex-col">
        {visibleSnapshots.length === 0 ? (
          <Empty className="min-h-0 flex-1">
            <EmptyDescription>暂无截图</EmptyDescription>
          </Empty>
        ) : (
          <div className={`grid gap-2 p-2 ${twoColumns ? "grid-cols-2" : "grid-cols-1"}`}>
            {visibleSnapshots.map((snapshot) => (
              <Button
                key={snapshot.position}
                type="button"
                variant="ghost"
                className="relative h-auto w-full overflow-hidden rounded-md p-0"
                aria-label={`跳转到 ${formatPlayerTime(snapshot.position)}`}
                onClick={() => onJump(snapshot.position)}
              >
                <img
                  src={snapshot.url}
                  alt={`${formatPlayerTime(snapshot.position)} 截图`}
                  loading="lazy"
                  decoding="async"
                  className="aspect-video w-full object-cover"
                />
                <span className="absolute bottom-0.5 left-0.5 rounded bg-black/70 px-1 py-0.5 font-mono text-[10px] leading-none text-white">
                  {formatPlayerTime(snapshot.position)}
                </span>
              </Button>
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

function VideoListPane({
  videos,
  currentPath,
  switchingPath,
  onSelectVideo,
  active,
  titleLines,
}: {
  videos: FileEntry[];
  currentPath: string;
  switchingPath: string | null;
  onSelectVideo: (entry: FileEntry) => void;
  active: boolean;
  titleLines: number;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const initiallyCenteredRef = useRef(false);

  useLayoutEffect(() => {
    if (!active || initiallyCenteredRef.current) return;

    let settleFrame = 0;
    const layoutFrame = window.requestAnimationFrame(() => {
      settleFrame = window.requestAnimationFrame(() => {
        const viewport = viewportRef.current;
        if (!viewport || viewport.clientHeight <= 0) return;
        const currentItem = viewport.querySelector<HTMLElement>('[data-current-video="true"]');
        if (!currentItem) return;

        const viewportRect = viewport.getBoundingClientRect();
        const itemRect = currentItem.getBoundingClientRect();
        const target = viewport.scrollTop
          + itemRect.top
          - viewportRect.top
          - (viewport.clientHeight - itemRect.height) / 2;
        const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        viewport.scrollTop = Math.max(0, Math.min(maxScrollTop, target));
        initiallyCenteredRef.current = true;
      });
    });

    return () => {
      window.cancelAnimationFrame(layoutFrame);
      if (settleFrame) window.cancelAnimationFrame(settleFrame);
    };
  }, [active, currentPath, videos]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border p-3">
        <div className="text-sm font-medium">同目录视频</div>
        <div className="shrink-0 text-xs text-muted-foreground">共 {videos.length} 个视频</div>
      </div>
      <ScrollArea viewportRef={viewportRef} className="min-h-0 flex-1">
        <div className="grid gap-1 p-2">
          {videos.map((video) => {
            const current = video.path === currentPath;
            const switching = video.path === switchingPath;
            const modifiedAt = formatDate(video.modifiedAt);
            return (
              <Button
                key={video.path}
                type="button"
                variant={current ? "secondary" : "ghost"}
                className="h-auto min-w-0 w-full justify-start gap-2 overflow-hidden px-2 py-2 text-left"
                aria-current={current ? "true" : undefined}
                data-current-video={current ? "true" : undefined}
                disabled={switchingPath !== null}
                onClick={() => {
                  if (!current) onSelectVideo(video);
                }}
              >
                {switching ? <LoaderCircle className="animate-spin" /> : current ? <Play /> : null}
                <span className="w-0 min-w-0 flex-1 overflow-hidden">
                  <TruncatedName name={video.name} lines={titleLines} className="text-sm font-medium" />
                  <span className="mt-0.5 flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="shrink-0">{formatSize(video.size)}</span>
                    <span className="min-w-0 truncate text-right" title={modifiedAt}>{modifiedAt}</span>
                  </span>
                </span>
              </Button>
            );
          })}
        </div>
      </ScrollArea>
    </div>
  );
}

function VideoPlayerSidebar({
  className,
  titleLines,
  twoColumns = false,
  visible = true,
  tab,
  onTabChange,
  onClose,
  videos,
  currentPath,
  switchingPath,
  onSelectVideo,
  ...snapshotProps
}: {
  className: string;
  titleLines: number;
  twoColumns?: boolean;
  visible?: boolean;
  tab: PlayerSidebarTab;
  onTabChange: (tab: PlayerSidebarTab) => void;
  onClose?: () => void;
  videos: FileEntry[];
  currentPath: string;
  switchingPath: string | null;
  onSelectVideo: (entry: FileEntry) => void;
} & Omit<Parameters<typeof VideoSnapshotPane>[0], "twoColumns">) {
  return (
    <aside
      className={className}
      aria-label="播放器侧栏"
      aria-hidden={!visible}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <Tabs
        value={tab}
        onValueChange={(value) => onTabChange(value as PlayerSidebarTab)}
        className="min-h-0 flex-1 gap-0 overflow-hidden"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border p-2">
          <TabsList className="grid min-w-0 flex-1 grid-cols-2">
            <TabsTrigger value="snapshots">关键帧截图</TabsTrigger>
            <TabsTrigger value="videos">视频列表</TabsTrigger>
          </TabsList>
          {onClose && (
            <Button type="button" size="icon-sm" variant="ghost" aria-label="关闭播放器侧栏" onClick={onClose}>
              <X />
            </Button>
          )}
        </div>
        <TabsContent value="snapshots" keepMounted className="flex min-h-0 overflow-hidden">
          <VideoSnapshotPane twoColumns={twoColumns} {...snapshotProps} />
        </TabsContent>
        <TabsContent value="videos" keepMounted className="flex min-h-0 overflow-hidden">
          <VideoListPane
            titleLines={titleLines}
            videos={videos}
            currentPath={currentPath}
            switchingPath={switchingPath}
            onSelectVideo={onSelectVideo}
            active={visible && tab === "videos"}
          />
        </TabsContent>
      </Tabs>
    </aside>
  );
}

function VideoPlayer({
  src,
  fileSize,
  remotePath,
  modifiedAt,
  initialPosition,
  onPersistProgress,
  isAndroid,
  isMobile,
  mobileLongPressRate,
  defaultMuted,
  showRemainingTime,
  titleLines,
  fullscreenHUDEnabled,
  fullscreenHUDSideOffsetPX,
  directoryVideos,
  onSelectVideo,
}: {
  src: string;
  fileSize: number;
  remotePath: string;
  modifiedAt: string;
  initialPosition: number;
  onPersistProgress: (remotePath: string, position: number, duration: number) => void;
  isAndroid: boolean;
  isMobile: boolean;
  mobileLongPressRate: number;
  defaultMuted: boolean;
  showRemainingTime: boolean;
  titleLines: number;
  fullscreenHUDEnabled: boolean;
  fullscreenHUDSideOffsetPX: number;
  directoryVideos: FileEntry[];
  onSelectVideo: (entry: FileEntry) => Promise<void>;
}) {
  type GestureMode = "pending" | "seek" | "brightness";
  type AndroidPlayerBridge = {
    playerEnsureBrightnessAccess?: () => boolean;
    playerGetBrightness?: () => string;
    playerSetBrightness?: (percent: number) => void;
    playerGetSystemBarInsets?: () => string;
    playerGetPower?: () => string;
    playerSetFullscreen?: (fullscreen: boolean, portrait: boolean) => void;
  };

  const frameRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const remotePathRef = useRef(remotePath);
  remotePathRef.current = remotePath;
  const miniProgressRef = useRef<HTMLDivElement | null>(null);
  const gestureFeedbackRef = useRef<HTMLDivElement | null>(null);
  const gestureFeedbackHideTimerRef = useRef<number | null>(null);
  const lastPersistedAt = useRef(0);
  const endedRef = useRef(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const nativeFullscreenRef = useRef(false);
  const [webFullscreen, setWebFullscreen] = useState(false);
  const [fullscreenSidePanelOpen, setFullscreenSidePanelOpen] = useState(false);
  const [sidePanelTab, setSidePanelTab] = useState<PlayerSidebarTab>("snapshots");
  const [switchingVideoPath, setSwitchingVideoPath] = useState<string | null>(null);
  const hudRef = useRef<FullscreenHUDHandle | null>(null);
  const [videoDuration, setVideoDuration] = useState(0);
  const [motionReadySource, setMotionReadySource] = useState<string | null>(null);
  const setHUDProgress = useCallback((progress: { position: number; duration: number }) => hudRef.current?.updateProgress(progress), []);
  const [videoSnapshots, setVideoSnapshots] = useState<VideoSnapshot[]>([]);
  const [videoSnapshotsLoading, setVideoSnapshotsLoading] = useState(true);
  const [videoSnapshotExtracting, setVideoSnapshotExtracting] = useState(false);
  const [videoSnapshotPlannedCount, setVideoSnapshotPlannedCount] = useState(0);
  const [videoSnapshotCompletedCount, setVideoSnapshotCompletedCount] = useState(0);
  const videoSnapshotAbortRef = useRef<AbortController | null>(null);
  const hudSliderDraggingRef = useRef(false);
  const hudGestureDraggingRef = useRef(false);
  const hudSeekPendingRef = useRef(false);
  const fullscreenActive = nativeFullscreen || webFullscreen;
  const fullscreenHUDVisible = fullscreenHUDEnabled && fullscreenActive;
  const gesture = useRef<{
    pointerId: number;
    mode: GestureMode;
    startX: number;
    startY: number;
    startBrightness: number;
    targetTime: number;
    lastSeekX: number;
    side: boolean;
    rect: DOMRect;
    viewportWidth: number;
  } | null>(null);

  const androidBridge = useCallback(() => {
    if (!isAndroid) return null;
    return (window as Window & { wails?: AndroidPlayerBridge }).wails ?? null;
  }, [isAndroid]);

  useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    setMotionReadySource(null);
    return waitForInitialPlaybackMotion(video, new URL(src, document.baseURI).href, () => setMotionReadySource(src));
  }, [src]);

  useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    video.muted = defaultMuted;

    // `autoPlay` alone lets the browser defer the actual play request until it
    // decides the media is ready enough. Issue the play request as soon as the
    // element is mounted so Video.js enters its playing state immediately while
    // buffering/decoding can continue in the background.
    void video.play().catch(() => {
      // Keep the native autoplay attribute as the fallback if the runtime
      // temporarily rejects an explicit request (for example autoplay policy).
    });
  }, [src, defaultMuted]);

  useEffect(() => {
    endedRef.current = false;
    lastPersistedAt.current = 0;
    hudSliderDraggingRef.current = false;
    hudGestureDraggingRef.current = false;
    hudSeekPendingRef.current = false;
    setVideoDuration(0);
    setHUDProgress({ position: initialPosition, duration: 0 });
  }, [initialPosition, src]);

  useEffect(() => {
    videoSnapshotAbortRef.current?.abort();
    videoSnapshotAbortRef.current = null;
    setVideoSnapshotExtracting(false);
    setVideoSnapshotPlannedCount(0);
    setVideoSnapshotCompletedCount(0);

    setVideoSnapshotsLoading(true);
    setVideoSnapshots([]);
    let disposed = false;
    const request = AppService.GetVideoSnapshots(remotePath, modifiedAt);
    void request
      .then((snapshots) => {
        if (!disposed) setVideoSnapshots(snapshots ?? []);
      })
      .catch((err) => {
        if (!disposed) toast.add({ title: "读取视频截图失败", description: errorMessage(err), type: "error" });
      })
      .finally(() => {
        if (!disposed) setVideoSnapshotsLoading(false);
      });

    return () => {
      disposed = true;
      request.cancel("video player closed");
      videoSnapshotAbortRef.current?.abort();
      videoSnapshotAbortRef.current = null;
    };
  }, [modifiedAt, remotePath]);

  useEffect(() => {
    const plannedTimes = plannedVideoSnapshotTimes(videoDuration);
    setVideoSnapshotPlannedCount(plannedTimes.length);
    if (videoSnapshotExtracting) return;
    setVideoSnapshotCompletedCount(
      plannedTimes.filter((position) => hasVideoSnapshotAt(videoSnapshots, position)).length,
    );
  }, [videoDuration, videoSnapshotExtracting, videoSnapshots]);

  const startVideoSnapshotExtraction = useCallback(async (refreshAll = false) => {
    if (videoSnapshotsLoading || videoSnapshotExtracting) return;
    const sourceVideo = videoRef.current;
    const duration = sourceVideo?.duration ?? 0;
    if (!sourceVideo || !Number.isFinite(duration) || duration <= 0) {
      toast.add({ title: "暂时无法提取截图", description: "视频时长尚未加载完成", type: "error" });
      return;
    }

    const plannedTimes = plannedVideoSnapshotTimes(duration);
    const missingTimes = refreshAll
      ? plannedTimes
      : plannedTimes.filter((position) => !hasVideoSnapshotAt(videoSnapshots, position));
    const completedCount = refreshAll ? 0 : plannedTimes.length - missingTimes.length;
    setVideoSnapshotPlannedCount(plannedTimes.length);
    setVideoSnapshotCompletedCount(completedCount);

    if (missingTimes.length === 0) return;

    videoSnapshotAbortRef.current?.abort();
    const controller = new AbortController();
    videoSnapshotAbortRef.current = controller;
    setVideoSnapshotExtracting(true);

    try {
      await extractVideoSnapshots(
        src,
        missingTimes,
        controller.signal,
        sourceVideo,
        async (snapshot) => {
          const saveRequest = AppService.SaveVideoSnapshot(remotePath, modifiedAt, snapshot.requestedPosition, snapshot.position, snapshot.dataUrl);
          const cancelSave = () => saveRequest.cancel("video snapshot extraction aborted");
          controller.signal.addEventListener("abort", cancelSave, { once: true });
          try {
            await saveRequest;
          } finally {
            controller.signal.removeEventListener("abort", cancelSave);
          }
          if (controller.signal.aborted) return;
          setVideoSnapshots((current) => (
            [
              ...current.filter((item) => Math.abs(item.requestedPosition - snapshot.requestedPosition) > 0.001),
              { requestedPosition: snapshot.requestedPosition, position: snapshot.position, url: snapshot.dataUrl },
            ]
              .sort((a, b) => a.position - b.position)
          ));
          setVideoSnapshotCompletedCount((current) => Math.min(plannedTimes.length, current + 1));
        },
        fileSize,
      );
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError") && !controller.signal.aborted) {
        toast.add({ title: "提取视频截图失败", description: errorMessage(err), type: "error" });
      }
    } finally {
      if (videoSnapshotAbortRef.current === controller) {
        videoSnapshotAbortRef.current = null;
        setVideoSnapshotExtracting(false);
      }
    }
  }, [fileSize, modifiedAt, remotePath, src, videoSnapshotExtracting, videoSnapshots, videoSnapshotsLoading]);

  const stopVideoSnapshotExtraction = useCallback(() => {
    videoSnapshotAbortRef.current?.abort();
  }, []);

  const jumpToVideoSnapshot = useCallback((position: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(position)) return;
    void videoSeekControllers.get(video)?.seek(position);
  }, []);

  const setAndroidFullscreen = useCallback((fullscreen: boolean) => {
    if (!isAndroid) return;
    const video = videoRef.current;
    const portrait = Boolean(
      fullscreen
      && video
      && video.videoHeight > 0
      && video.videoHeight > video.videoWidth,
    );
    nativeFullscreenRef.current = fullscreen;
    androidBridge()?.playerSetFullscreen?.(fullscreen, portrait);
    setNativeFullscreen(fullscreen);
  }, [androidBridge, isAndroid]);

  const toggleAndroidFullscreen = useCallback(() => {
    setAndroidFullscreen(!nativeFullscreen);
  }, [nativeFullscreen, setAndroidFullscreen]);

  useEffect(() => {
    if (!isAndroid) return;
    const backWindow = window as Window & { __drivePlayerExitFullscreen?: () => boolean };
    backWindow.__drivePlayerExitFullscreen = () => {
      if (!nativeFullscreen) return false;
      setAndroidFullscreen(false);
      return true;
    };
    return () => {
      delete backWindow.__drivePlayerExitFullscreen;
    };
  }, [isAndroid, nativeFullscreen, setAndroidFullscreen]);

  // Native fullscreen is tied to the lifetime of the player itself. Keeping
  // this teardown separate prevents gesture-effect dependency changes from
  // accidentally issuing an "exit fullscreen" call while still mounted.
  useEffect(() => {
    if (!isAndroid) return;
    return () => {
      nativeFullscreenRef.current = false;
      androidBridge()?.playerSetFullscreen?.(false, false);
    };
  }, [androidBridge, isAndroid]);

  useEffect(() => {
    const syncWebFullscreen = () => {
      if (isAndroid) {
        setWebFullscreen(false);
        return;
      }
      const frame = frameRef.current;
      const fullscreenElement = document.fullscreenElement;
      setWebFullscreen(Boolean(
        frame
        && fullscreenElement
        && (
          frame === fullscreenElement
          || frame.contains(fullscreenElement)
          || fullscreenElement.contains(frame)
        ),
      ));
    };

    syncWebFullscreen();
    document.addEventListener("fullscreenchange", syncWebFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncWebFullscreen);
  }, [isAndroid]);

  useEffect(() => {
    if (!fullscreenActive) {
      setFullscreenSidePanelOpen(false);
    }
  }, [fullscreenActive]);


  const clearGestureFeedbackHideTimer = useCallback(() => {
    if (gestureFeedbackHideTimerRef.current === null) return;
    window.clearTimeout(gestureFeedbackHideTimerRef.current);
    gestureFeedbackHideTimerRef.current = null;
  }, []);

  const showGestureFeedback = useCallback((message: string) => {
    clearGestureFeedbackHideTimer();
    const feedback = gestureFeedbackRef.current;
    if (!feedback) return;
    feedback.textContent = message;
    feedback.hidden = false;
  }, [clearGestureFeedbackHideTimer]);

  const hideGestureFeedback = useCallback(() => {
    clearGestureFeedbackHideTimer();
    const feedback = gestureFeedbackRef.current;
    if (feedback) feedback.hidden = true;
  }, [clearGestureFeedbackHideTimer]);

  const scheduleGestureFeedbackHide = useCallback((delayMs = 550) => {
    clearGestureFeedbackHideTimer();
    gestureFeedbackHideTimerRef.current = window.setTimeout(() => {
      gestureFeedbackHideTimerRef.current = null;
      const feedback = gestureFeedbackRef.current;
      if (feedback) feedback.hidden = true;
    }, delayMs);
  }, [clearGestureFeedbackHideTimer]);

  const persistProgress = useCallback((video: HTMLVideoElement) => {
    const position = video.currentTime;
    const duration = video.duration;
    if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return;
    lastPersistedAt.current = Date.now();
    onPersistProgress(remotePathRef.current, position, duration);
  }, [onPersistProgress]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onComplete = () => {
      if (hudGestureDraggingRef.current || hudSliderDraggingRef.current) return;
      hudSeekPendingRef.current = false;
      setHUDProgress({ position: video.currentTime, duration: video.duration });
      persistProgress(video);
    };
    video.addEventListener(VIDEO_SEEK_COMPLETE_EVENT, onComplete);
    return () => video.removeEventListener(VIDEO_SEEK_COMPLETE_EVENT, onComplete);
  }, [persistProgress]);

  const selectDirectoryVideo = useCallback(async (entry: FileEntry) => {
    if (entry.path === remotePath || switchingVideoPath !== null) return;
    const currentVideo = videoRef.current;
    if (currentVideo) persistProgress(currentVideo);
    setSwitchingVideoPath(entry.path);
    try {
      await onSelectVideo(entry);
      setSidePanelTab("videos");
    } catch (err) {
      toast.add({ title: "切换视频失败", description: errorMessage(err), type: "error" });
    } finally {
      setSwitchingVideoPath(null);
    }
  }, [onSelectVideo, persistProgress, remotePath, switchingVideoPath]);

  const syncHUDWithTimeSlider = useCallback((progress: { position: number; duration: number; dragging: boolean }) => {
    const controller = videoRef.current && videoSeekControllers.get(videoRef.current);
    if (progress.dragging) {
      controller?.beginScrub();
      controller?.preview(progress.position);
      hudSliderDraggingRef.current = true;
      hudSeekPendingRef.current = true;
      if (fullscreenHUDVisible) setHUDProgress({ position: progress.position, duration: progress.duration });
      return;
    }
    if (hudSliderDraggingRef.current) {
      hudSliderDraggingRef.current = false;
      // Keep the final slider target visible until the media confirms the seek.
      // Otherwise an old timeupdate can make the HUD jump backwards while data loads.
      hudSeekPendingRef.current = true;
      controller?.endScrub();
    }
  }, [fullscreenHUDVisible]);

  useEffect(() => {
    const miniProgress = miniProgressRef.current;
    const playerRoot = miniProgress?.closest(".drive-video-skin");
    const timeSlider = playerRoot?.querySelector<HTMLElement>(".media-time-slider");
    if (!miniProgress || !timeSlider) return;

    const syncProgressUI = () => {
      const fill = timeSlider.style.getPropertyValue("--media-slider-fill").trim();
      miniProgress.style.setProperty("--video-mini-progress", fill || "0%");
    };

    syncProgressUI();
    const observer = new MutationObserver(syncProgressUI);
    observer.observe(timeSlider, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => {
    if (endedRef.current) return;
    const video = videoRef.current;
    if (video) persistProgress(video);
  }, [persistProgress]);

  useEffect(() => {
    const frame = frameRef.current;
    const root = frame?.querySelector<HTMLElement>(".media-player-pane");
    if (!frame || !root) return;

    const systemPointerIds = new Set<number>();
    const systemTouchIds = new Set<number>();
    let suppressSystemGestureClickUntil = 0;
    let suppressLongPressClickUntil = 0;
    let suppressPlayerGestureClickUntil = 0;
    let longPressTimer: number | null = null;
    let longPress: {
      pointerId: number;
      startX: number;
      startY: number;
      previousRate: number;
      active: boolean;
    } | null = null;
    const isControlsTarget = (target: EventTarget | null) => {
      return target instanceof Element && Boolean(target.closest(
        ".media-controls--root, .video-player-sidebar--fullscreen, button, [role='slider'], input, select, textarea, a",
      ));
    };

    const isFullscreenSidePanelTarget = (target: EventTarget | null) => {
      return target instanceof Element && Boolean(target.closest(".video-player-sidebar--fullscreen"));
    };

    const resetVisibleControlsAutoHide = () => {
      root.closest<HTMLElement>(".drive-video-skin")
        ?.dispatchEvent(new Event(DRIVE_VIDEO_CONTROLS_ACTIVITY_EVENT));
    };

    const getSystemGestureGuards = () => {
      let top = 0;
      let bottom = 0;
      if (!nativeFullscreenRef.current) return { top, bottom };
      try {
        const insets = JSON.parse(androidBridge()?.playerGetSystemBarInsets?.() ?? "{}");
        const density = Math.max(1, window.devicePixelRatio);
        const topInsetPx = insets?.top;
        const bottomInsetPx = insets?.bottom;
        top = typeof topInsetPx === "number" && Number.isFinite(topInsetPx)
          ? Math.max(24, topInsetPx / density + 12)
          : 36;
        bottom = typeof bottomInsetPx === "number" && Number.isFinite(bottomInsetPx)
          ? Math.max(24, bottomInsetPx / density + 12)
          : 36;
      } catch {
        top = 36;
        bottom = 36;
      }
      return { top, bottom };
    };

    const isSystemGestureStart = (clientY: number) => {
      if (!nativeFullscreenRef.current) return false;
      const rect = root.getBoundingClientRect();
      const relativeY = clientY - rect.top;
      const guards = getSystemGestureGuards();
      return relativeY <= guards.top || relativeY >= rect.height - guards.bottom;
    };

    const clearLongPressTimer = () => {
      if (longPressTimer === null) return;
      window.clearTimeout(longPressTimer);
      longPressTimer = null;
    };

    const resetLongPress = (restoreRate: boolean) => {
      clearLongPressTimer();
      const current = longPress;
      longPress = null;
      if (!restoreRate || !current?.active) return;
      const video = videoRef.current;
      if (video) video.playbackRate = current.previousRate;
    };

    const formatLongPressRate = (rate: number) => {
      return `${rate.toFixed(2).replace(/\.?0+$/, "")}×`;
    };

    const startLongPress = (event: PointerEvent, video: HTMLVideoElement) => {
      if (!isMobile || event.pointerType === "mouse" || !event.isPrimary || video.paused) return;
      resetLongPress(true);
      longPress = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        previousRate: video.playbackRate,
        active: false,
      };
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null;
        const current = longPress;
        const currentVideo = videoRef.current;
        if (!current || current.pointerId !== event.pointerId || !currentVideo) return;
        current.previousRate = currentVideo.playbackRate;
        current.active = true;
        if (gesture.current?.pointerId === event.pointerId) gesture.current = null;
        currentVideo.playbackRate = mobileLongPressRate;
        showGestureFeedback(formatLongPressRate(mobileLongPressRate));
      }, 500);
    };

    const onPointerDown = (event: PointerEvent) => {
      const video = videoRef.current;
      if (!video) return;
      if (isFullscreenSidePanelTarget(event.target)) {
        resetLongPress(true);
        gesture.current = null;
        hideGestureFeedback();
        return;
      }
      const rect = root.getBoundingClientRect();
      const relativeX = event.clientX - rect.left;
      const relativeY = event.clientY - rect.top;
      const guards = getSystemGestureGuards();
      const startsInSystemGestureZone = isAndroid && nativeFullscreenRef.current
        && (relativeY <= guards.top || relativeY >= rect.height - guards.bottom);
      if (startsInSystemGestureZone) {
        resetLongPress(true);
        systemPointerIds.add(event.pointerId);
        gesture.current = null;
        hideGestureFeedback();
        // Keep Android's edge gestures available but keep the media player's
        // Gesture/controls from seeing any part of this pointer sequence.
        // Deliberately do not preventDefault(): the OS still owns the gesture.
        event.stopImmediatePropagation();
        return;
      }
      if (isControlsTarget(event.target)) return;
      startLongPress(event, video);
      if (!isAndroid) return;
      if (event.pointerType === "mouse" || !event.isPrimary) return;
      // A new gesture owns the feedback lifetime. Cancel the previous release
      // timer immediately so rapid swipe/release/swipe sequences cannot have an
      // old timeout hide the new brightness indicator.
      clearGestureFeedbackHideTimer();
      const side = relativeX <= rect.width * 0.2 || relativeX >= rect.width * 0.8;
      let startBrightness = 0.5;
      if (side) {
        try {
          const value = JSON.parse(androidBridge()?.playerGetBrightness?.() ?? "{}")?.value;
          if (typeof value === "number" && Number.isFinite(value)) startBrightness = value;
        } catch {
          // Keep the neutral fallback if the native reading is unavailable.
        }
      }
      gesture.current = {
        pointerId: event.pointerId,
        mode: "pending",
        startX: event.clientX,
        startY: event.clientY,
        startBrightness,
        targetTime: videoSeekControllers.get(video)?.position ?? video.currentTime,
        lastSeekX: event.clientX,
        side,
        rect,
        viewportWidth: Math.max(1, window.visualViewport?.width ?? window.innerWidth ?? rect.width),
      };
      try {
        root.setPointerCapture(event.pointerId);
      } catch {
        // Some WebView builds may reject capture for a pointer that has already ended.
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (systemPointerIds.has(event.pointerId)) {
        event.stopImmediatePropagation();
        return;
      }
      const currentLongPress = longPress;
      if (currentLongPress?.pointerId === event.pointerId) {
        const dx = event.clientX - currentLongPress.startX;
        const dy = event.clientY - currentLongPress.startY;
        if (currentLongPress.active) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        if (Math.hypot(dx, dy) >= GESTURE_ACTIVATION_DISTANCE) {
          clearLongPressTimer();
          longPress = null;
        }
      }
      const current = gesture.current;
      const video = videoRef.current;
      if (!current || current.pointerId !== event.pointerId || !video) return;
      if (!isAndroid) return;

      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      if (current.mode === "pending") {
        if (absX >= GESTURE_ACTIVATION_DISTANCE && absX > absY * 1.05) {
          current.mode = "seek";
          videoSeekControllers.get(video)?.beginScrub();
          current.lastSeekX = event.clientX;
          hudGestureDraggingRef.current = true;
          hideGestureFeedback();
          resetVisibleControlsAutoHide();
        }
        else if (current.side && absY >= GESTURE_ACTIVATION_DISTANCE && absY > absX * 1.05) {
          if (androidBridge()?.playerEnsureBrightnessAccess?.() === false) {
            gesture.current = null;
            return;
          }
          current.mode = "brightness";
        }
        else return;

      }

      event.preventDefault();
      event.stopImmediatePropagation();

      if (current.mode === "brightness") {
        const brightnessDY = removeGestureActivationDistance(dy);
        const rawPercent = (current.startBrightness - brightnessDY / current.rect.height) * 100;
        const percent = Math.max(5, Math.min(100, Math.round(rawPercent / 5) * 5));
        androidBridge()?.playerSetBrightness?.(percent);
        showGestureFeedback(`亮度 ${percent}%`);
        return;
      }

      const duration = video.duration;
      if (!Number.isFinite(duration) || duration <= 0) return;
      const pendingSeekDX = event.clientX - current.lastSeekX;
      // 只按累计滑动距离触发 seek，避免刷新率、停留时间或原地抖动改变进度。
      if (Math.abs(pendingSeekDX) >= GESTURE_SEEK_DISTANCE_PX) {
        current.targetTime = Math.max(
          0,
          Math.min(duration, current.targetTime + (pendingSeekDX / current.viewportWidth) * duration),
        );
        current.lastSeekX = event.clientX;
        hudSeekPendingRef.current = true;
        if (fullscreenHUDVisible) {
          setHUDProgress({ position: current.targetTime, duration });
        }
        videoSeekControllers.get(video)?.preview(current.targetTime);
        resetVisibleControlsAutoHide();
      }
    };

    const finishPointer = (event: PointerEvent) => {
      if (systemPointerIds.delete(event.pointerId)) {
        suppressSystemGestureClickUntil = performance.now() + 1000;
        event.stopImmediatePropagation();
        return;
      }
      const currentLongPress = longPress;
      if (currentLongPress?.pointerId === event.pointerId) {
        clearLongPressTimer();
        longPress = null;
        if (currentLongPress.active) {
          const video = videoRef.current;
          if (video) video.playbackRate = currentLongPress.previousRate;
          if (gesture.current?.pointerId === event.pointerId) gesture.current = null;
          try {
            if (root.hasPointerCapture(event.pointerId)) root.releasePointerCapture(event.pointerId);
          } catch {
            // The pointer may already have been released by the WebView.
          }
          suppressLongPressClickUntil = performance.now() + 600;
          event.preventDefault();
          event.stopImmediatePropagation();
          if (event.type === "pointercancel") hideGestureFeedback();
          else scheduleGestureFeedbackHide(250);
          return;
        }
      }
      const current = gesture.current;
      if (!current || current.pointerId !== event.pointerId) return;
      gesture.current = null;
      try {
        if (root.hasPointerCapture(event.pointerId)) root.releasePointerCapture(event.pointerId);
      } catch {
        // The pointer may already have been released by the WebView.
      }
      if (current.mode === "seek") {
        const video = videoRef.current;
        hudGestureDraggingRef.current = false;
        if (video) videoSeekControllers.get(video)?.endScrub();
        suppressPlayerGestureClickUntil = performance.now() + 600;
        if (video && videoSeekControllers.get(video)?.pending) {
          hudSeekPendingRef.current = true;
        } else if (video) {
          hudSeekPendingRef.current = false;
          setHUDProgress({ position: video.currentTime, duration: video.duration });
          persistProgress(video);
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        hideGestureFeedback();
        resetVisibleControlsAutoHide();
        return;
      }
      if (current.mode === "brightness") {
        suppressPlayerGestureClickUntil = performance.now() + 600;
        event.preventDefault();
        event.stopImmediatePropagation();
        scheduleGestureFeedbackHide();
        return;
      }

      if (event.type === "pointercancel") {
        hideGestureFeedback();
        return;
      }

      hideGestureFeedback();
    };

    const onTouchStart = (event: TouchEvent) => {
      if (!isAndroid || !nativeFullscreenRef.current) return;
      if (isFullscreenSidePanelTarget(event.target)) return;
      let systemGestureStarted = false;
      for (const touch of Array.from(event.changedTouches)) {
        if (isSystemGestureStart(touch.clientY)) {
          systemTouchIds.add(touch.identifier);
          systemGestureStarted = true;
        }
      }
      if (systemGestureStarted) event.stopImmediatePropagation();
    };

    const onTouchMove = (event: TouchEvent) => {
      if (Array.from(event.changedTouches).some((touch) => systemTouchIds.has(touch.identifier))) {
        event.stopImmediatePropagation();
      }
    };

    const finishTouch = (event: TouchEvent) => {
      let systemGestureEnded = false;
      for (const touch of Array.from(event.changedTouches)) {
        if (systemTouchIds.delete(touch.identifier)) systemGestureEnded = true;
      }
      if (systemGestureEnded) {
        suppressSystemGestureClickUntil = performance.now() + 1000;
        event.stopImmediatePropagation();
      }
    };

    const onClick = (event: MouseEvent) => {
      const now = performance.now();
      if (
        now >= suppressSystemGestureClickUntil
        && now >= suppressLongPressClickUntil
        && now >= suppressPlayerGestureClickUntil
      ) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    const onContextMenu = (event: MouseEvent) => {
      if (!isMobile || isControlsTarget(event.target)) return;
      event.preventDefault();
    };

    frame.addEventListener("pointerdown", onPointerDown, true);
    frame.addEventListener("pointermove", onPointerMove, { capture: true, passive: false });
    frame.addEventListener("pointerup", finishPointer, { capture: true, passive: false });
    frame.addEventListener("pointercancel", finishPointer, { capture: true, passive: false });
    frame.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
    frame.addEventListener("touchmove", onTouchMove, { capture: true, passive: true });
    frame.addEventListener("touchend", finishTouch, { capture: true, passive: true });
    frame.addEventListener("touchcancel", finishTouch, { capture: true, passive: true });
    frame.addEventListener("click", onClick, true);
    frame.addEventListener("contextmenu", onContextMenu, true);

    return () => {
      resetLongPress(true);
      const video = videoRef.current;
      if (video && gesture.current?.mode === "seek") videoSeekControllers.get(video)?.endScrub();
      gesture.current = null;
      hudGestureDraggingRef.current = false;
      hudSeekPendingRef.current = false;
      clearGestureFeedbackHideTimer();
      frame.removeEventListener("pointerdown", onPointerDown, true);
      frame.removeEventListener("pointermove", onPointerMove, true);
      frame.removeEventListener("pointerup", finishPointer, true);
      frame.removeEventListener("pointercancel", finishPointer, true);
      frame.removeEventListener("touchstart", onTouchStart, true);
      frame.removeEventListener("touchmove", onTouchMove, true);
      frame.removeEventListener("touchend", finishTouch, true);
      frame.removeEventListener("touchcancel", finishTouch, true);
      frame.removeEventListener("click", onClick, true);
      frame.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, [androidBridge, clearGestureFeedbackHideTimer, fullscreenHUDVisible, hideGestureFeedback, isAndroid, isMobile, mobileLongPressRate, persistProgress, scheduleGestureFeedbackHide, showGestureFeedback]);

  return (
    <div className={`video-player-layout${isMobile ? " video-player-layout--mobile" : " video-player-layout--desktop"}`}>
      <div
        ref={frameRef}
        data-restoring-playback={motionReadySource !== src ? "" : undefined}
        className={`video-player-frame${isAndroid ? " video-player-frame--android" : ""}${nativeFullscreen ? " video-player-frame--fullscreen" : ""}`}
      >
        <Player>
          <DriveVideoSkin
            fullscreen={fullscreenActive}
            nativeFullscreen={isAndroid ? { active: nativeFullscreen, onToggle: toggleAndroidFullscreen } : undefined}
            mobile={isMobile}
            showRemainingTime={showRemainingTime}
            onTimeSliderProgress={syncHUDWithTimeSlider}
            sidePanel={fullscreenActive ? (
              <VideoPlayerSidebar
                titleLines={titleLines}
                className={`video-player-sidebar video-player-sidebar--fullscreen${fullscreenSidePanelOpen ? "" : " video-player-sidebar--closed"}`}
                visible={fullscreenSidePanelOpen}
                tab={sidePanelTab}
                onTabChange={setSidePanelTab}
                loading={videoSnapshotsLoading}
                snapshots={videoSnapshots}
                extracting={videoSnapshotExtracting}
                completedCount={videoSnapshotCompletedCount}
                plannedCount={videoSnapshotPlannedCount}
                onExtract={(refreshAll) => void startVideoSnapshotExtraction(refreshAll)}
                onStop={stopVideoSnapshotExtraction}
                onClose={() => setFullscreenSidePanelOpen(false)}
                onJump={jumpToVideoSnapshot}
                videos={directoryVideos}
                currentPath={remotePath}
                switchingPath={switchingVideoPath}
                onSelectVideo={(entry) => void selectDirectoryVideo(entry)}
              />
            ) : undefined}
            sidePanelControl={fullscreenActive ? {
              active: fullscreenSidePanelOpen,
              onToggle: () => setFullscreenSidePanelOpen((open) => !open),
            } : undefined}
          >
          <Video
            ref={videoRef}
            src={src}
            tabIndex={-1}
            onFocus={(event) => event.currentTarget.blur()}
            playsInline
            muted={defaultMuted}
            autoPlay
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              setVideoDuration(video.duration);
              endedRef.current = false;
              hudSliderDraggingRef.current = false;
              hudGestureDraggingRef.current = false;
              hudSeekPendingRef.current = false;
              if (initialPosition > 0 && initialPosition <= video.duration) {
                video.currentTime = Math.min(initialPosition, Math.max(0, video.duration - 0.1));
              }
              setHUDProgress({ position: video.currentTime, duration: video.duration });
              if (isAndroid && nativeFullscreenRef.current) {
                setAndroidFullscreen(true);
              }
            }}
            onDurationChange={(event) => setVideoDuration(event.currentTarget.duration)}
            onTimeUpdate={(event) => {
              if (
                hudSeekPendingRef.current
                && !(videoSeekControllers.get(event.currentTarget)?.pending ?? event.currentTarget.seeking)
                && !hudSliderDraggingRef.current
                && !hudGestureDraggingRef.current
              ) {
                hudSeekPendingRef.current = false;
              }
              if (fullscreenHUDVisible && !hudSeekPendingRef.current) {
                setHUDProgress({ position: event.currentTarget.currentTime, duration: event.currentTarget.duration });
              }
              if (Date.now() - lastPersistedAt.current >= 3_000) {
                persistProgress(event.currentTarget);
              }
            }}
            onSeeked={(event) => {
              if (hudSliderDraggingRef.current) return;
              const controller = videoSeekControllers.get(event.currentTarget);
              if (hudGestureDraggingRef.current || controller?.pending) {
                hudSeekPendingRef.current = true;
                setHUDProgress({ position: controller?.position ?? event.currentTarget.currentTime, duration: event.currentTarget.duration });
                return;
              }
              hudSliderDraggingRef.current = false;
              hudSeekPendingRef.current = false;
              setHUDProgress({ position: event.currentTarget.currentTime, duration: event.currentTarget.duration });
              persistProgress(event.currentTarget);
            }}
            onEnded={(event) => {
              const video = event.currentTarget;
              endedRef.current = true;
              hudSliderDraggingRef.current = false;
              hudGestureDraggingRef.current = false;
              hudSeekPendingRef.current = false;
              setHUDProgress({ position: video.duration, duration: video.duration });
              if (Number.isFinite(video.duration) && video.duration > 0) {
                lastPersistedAt.current = Date.now();
                onPersistProgress(remotePathRef.current, video.duration, video.duration);
              }
            }}
          />
          <div className="video-mini-progress" aria-hidden="true">
            <div ref={miniProgressRef} className="video-mini-progress__fill" />
          </div>
          <div ref={gestureFeedbackRef} className="media-surface video-gesture-feedback" hidden aria-live="polite" />
          {fullscreenHUDVisible && <FullscreenHUD ref={hudRef} videoRef={videoRef} isAndroid={isAndroid} androidBridge={androidBridge} sideOffset={fullscreenHUDSideOffsetPX} />}
          </DriveVideoSkin>
        </Player>
      </div>

      <VideoPlayerSidebar
        titleLines={titleLines}
        className={`video-player-sidebar${fullscreenActive ? " video-player-sidebar--detached-hidden" : ""}`}
        visible={!fullscreenActive}
        twoColumns={isMobile}
        tab={sidePanelTab}
        onTabChange={setSidePanelTab}
        loading={videoSnapshotsLoading}
        snapshots={videoSnapshots}
        extracting={videoSnapshotExtracting}
        completedCount={videoSnapshotCompletedCount}
        plannedCount={videoSnapshotPlannedCount}
        onExtract={(refreshAll) => void startVideoSnapshotExtraction(refreshAll)}
        onStop={stopVideoSnapshotExtraction}
        onJump={jumpToVideoSnapshot}
        videos={directoryVideos}
        currentPath={remotePath}
        switchingPath={switchingVideoPath}
        onSelectVideo={(entry) => void selectDirectoryVideo(entry)}
      />
    </div>
  );
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return "未知错误";
  }
}

function isVideo(entry: FileEntry) {
  if (entry.isDirectory) return false;
  if (entry.contentType?.toLowerCase().startsWith("video/")) return true;
  const extension = entry.name.split(".").pop()?.toLowerCase() ?? "";
  return VIDEO_EXTENSIONS.has(extension);
}

function plannedVideoSnapshotTimes(duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  let count = 10;
  while (count > 1 && duration / (count + 1) < 1) count -= 1;
  return Array.from({ length: count }, (_, index) => duration * (index + 1) / (count + 1));
}

function hasVideoSnapshotAt(snapshots: VideoSnapshot[], position: number) {
  return snapshots.some((snapshot) => Math.abs(snapshot.requestedPosition - position) <= 0.05);
}

function hasCompleteVideoMediaMetadata(metadata?: VideoMediaMetadata) {
  return Boolean(
    metadata
      && metadata.width > 0
      && metadata.height > 0
      && Number.isFinite(metadata.frameRate)
      && metadata.frameRate > 0,
  );
}

function formatVideoMediaMetadata(metadata?: VideoMediaMetadata) {
  if (!hasCompleteVideoMediaMetadata(metadata) || !metadata) return "";
  return `${metadata.width}×${metadata.height}@${formatFrameRate(metadata.frameRate)}`;
}

function normalizePath(value: string) {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "/") return "/";
  return `/${trimmed.replace(/\\/g, "/").replace(/^\/+/, "")}`.replace(/\/{2,}/g, "/");
}

function parentDirectory(value: string) {
  const normalized = normalizePath(value);
  if (normalized === "/") return "/";
  const parts = normalized.split("/").filter(Boolean);
  parts.pop();
  return parts.length === 0 ? "/" : `/${parts.join("/")}`;
}

function breadcrumbs(value: string) {
  const parts = normalizePath(value).split("/").filter(Boolean);
  return parts.map((name, index) => ({
    name,
    path: `/${parts.slice(0, index + 1).join("/")}`,
  }));
}

type WebDAVAccountInput = {
  name: string;
  endpoint: string;
  username: string;
  password: string;
};

function WebDAVConnectionTestButton({ endpoint, username, password, disabled }: {
  endpoint: string;
  username: string;
  password: string;
  disabled?: boolean;
}) {
  const [testing, setTesting] = useState(false);
  const canTest = !testing && !disabled && Boolean(endpoint.trim());

  async function testConnection() {
    if (!canTest) return;
    setTesting(true);
    try {
      await AppService.TestWebDAVConnection(endpoint, username, password);
      toast.add({ title: "连接正常", type: "success" });
    } catch (err) {
      toast.add({ title: "连接失败", description: errorMessage(err), type: "error" });
    } finally {
      setTesting(false);
    }
  }

  return (
    <Button type="button" variant="outline" className="mr-auto" disabled={!canTest} onClick={() => void testConnection()}>
      {testing ? <Spinner /> : <Activity />}
      测试连接
    </Button>
  );
}

function EmptyAccountView({
  onAdd,
  initialError,
}: {
  onAdd: (input: WebDAVAccountInput) => Promise<void>;
  initialError?: string;
}) {
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(initialError ?? "");

  useEffect(() => {
    setError(initialError ?? "");
  }, [initialError]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await onAdd({ name, endpoint, username, password });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="login-shell">
      <Card className="w-full max-w-md shadow-xl shadow-black/5">
        <CardHeader className="space-y-4">
          <CardTitle className="text-2xl">添加账户</CardTitle>
        </CardHeader>
        <form onSubmit={submit} className="flex flex-col gap-(--card-spacing)">
          <CardContent className="space-y-4">
            {error && (
              <Alert variant="destructive">
                <CircleAlert className="size-4" />
                <AlertTitle>连接失败</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="grid gap-2">
              <Label htmlFor="webdav-name">名称</Label>
              <Input
                id="webdav-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="WebDAV"
                autoFocus
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="webdav-endpoint">WebDAV 地址</Label>
              <Input
                id="webdav-endpoint"
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
                placeholder="http://localhost:9000/dav"
                inputMode="url"
                spellCheck={false}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="webdav-username">账号</Label>
              <Input
                id="webdav-username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="可选"
                autoComplete="username"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="webdav-password">密码</Label>
              <Input
                id="webdav-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="可选"
                type="password"
                autoComplete="current-password"
              />
            </div>
          </CardContent>
          <CardFooter className="flex-row justify-end gap-2">
            <WebDAVConnectionTestButton endpoint={endpoint} username={username} password={password} disabled={submitting} />
            <Button
              type="submit"
              disabled={submitting || !name.trim() || !endpoint.trim()}
            >
              添加
            </Button>
          </CardFooter>
        </form>
      </Card>
      <Toaster />
    </main>
  );
}

function WebDAVAccountDialog({
  account,
  onClose,
  onSave,
}: {
  account: WebDAVAccountState | null;
  onClose: () => void;
  onSave: (input: WebDAVAccountInput) => Promise<void>;
}) {
  const [name, setName] = useState(account?.name ?? "");
  const [endpoint, setEndpoint] = useState(account?.endpoint ?? "");
  const [username, setUsername] = useState(account?.username ?? "");
  const [password, setPassword] = useState(account?.password ?? "");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await onSave({ name, endpoint, username, password });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{account ? "编辑账户" : "添加账户"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          {error && (
            <Alert variant="destructive">
              <CircleAlert className="size-4" />
              <AlertTitle>{account ? "保存失败" : "添加失败"}</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="grid gap-2">
            <Label htmlFor="account-webdav-name">名称</Label>
            <Input
              id="account-webdav-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="WebDAV"
              autoFocus
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="account-webdav-endpoint">WebDAV 地址</Label>
            <Input
              id="account-webdav-endpoint"
              value={endpoint}
              onChange={(event) => setEndpoint(event.target.value)}
              placeholder="http://localhost:9000/dav"
              inputMode="url"
              spellCheck={false}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="account-webdav-username">账号</Label>
            <Input
              id="account-webdav-username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="可选"
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="account-webdav-password">密码</Label>
            <div className="relative">
              <Input
                id="account-webdav-password"
                className="pr-10"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="可选"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
              />
              <Button
                className="absolute inset-y-0 right-1 my-auto"
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                title={showPassword ? "隐藏密码" : "显示密码"}
                onClick={() => setShowPassword((visible) => !visible)}
              >
                {showPassword ? <EyeOff /> : <Eye />}
              </Button>
            </div>
          </div>
          <DialogFooter className="flex-row justify-end">
            <WebDAVConnectionTestButton endpoint={endpoint} username={username} password={password} disabled={submitting} />
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              disabled={submitting || !name.trim() || !endpoint.trim()}
            >
              {account ? "保存" : "添加"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type SettingsTab = "accounts" | "display" | "playback" | "storage";

function SettingsTabPanel({ value, children }: { value: SettingsTab; children: ReactNode }) {
  return (
    <TabsContent value={value} keepMounted className="flex min-h-0 overflow-hidden">
      <ScrollArea className="min-h-0 flex-1">
        <div className="grid w-full gap-3 p-3 sm:gap-4 sm:p-6 sm:pt-4">{children}</div>
      </ScrollArea>
    </TabsContent>
  );
}

function App() {
  const userAgent = navigator.userAgent;
  const isAndroid = System.IsAndroid() || /Android/i.test(userAgent);
  const isIOS = System.IsIOS() || /iPhone|iPad|iPod/i.test(userAgent);
  const isMobile = System.IsMobile() || isAndroid || isIOS;
  const [directoryCacheSettings, setDirectoryCacheSettings] = useState<DirectoryCacheSettings>(() =>
    loadDirectoryCacheSettings(),
  );
  const [state, setState] = useState<AppState | null>(null);
  const [restoringSession, setRestoringSession] = useState(true);
  const [showInitialLoading, setShowInitialLoading] = useState(false);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const [thumbnailImages, setThumbnailImages] = useState<Record<string, string>>({});
  const [videoMetadataByPath, setVideoMetadataByPath] = useState<Record<string, VideoMediaMetadata>>({});
  const thumbnailImagesRef = useRef(thumbnailImages);
  const videoMetadataByPathRef = useRef(videoMetadataByPath);
  thumbnailImagesRef.current = thumbnailImages;
  videoMetadataByPathRef.current = videoMetadataByPath;
  const [videoMetadataStats, setVideoMetadataStats] = useState<VideoMetadataCacheStats>({ count: 0, totalBytes: 0 });
  const [refreshingVideoMetadataPaths, setRefreshingVideoMetadataPaths] = useState<Set<string>>(() => new Set());
  const [refreshingVideoCoverPaths, setRefreshingVideoCoverPaths] = useState<Set<string>>(() => new Set());
  const [videoSnapshotStats, setVideoSnapshotStats] = useState<VideoSnapshotCacheStats>({ count: 0, totalBytes: 0, coverCount: 0, coverBytes: 0, snapshotCount: 0, snapshotBytes: 0 });
  const [playbackProgressStats, setPlaybackProgressStats] = useState<PlaybackProgressStats>({ count: 0, totalBytes: 0 });
  const [providerBrowseStats, setAccountBrowseStats] = useState<Record<WebDAVAccountID, AccountBrowseStats>>({});
  const [currentPath, setCurrentPath] = useState("/");
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("accounts");
  const [accountDialogOpen, setAccountDialogOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<WebDAVAccountState | null>(null);
  const [testingAccountIDs, setTestingAccountIDs] = useState<Set<string>>(() => new Set());
  const [accountPendingDelete, setAccountPendingDelete] = useState<WebDAVAccountState | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [fileAction, setFileAction] = useState<FileAction | null>(null);
  const fileActionDialogRef = useRef<FileActionDialogHandle>(null);
  const [activeVideo, setActiveVideo] = useState<ActiveVideo | null>(null);
  const [videoDialogOpen, setVideoDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [preparingCachedDirectory, setPreparingCachedDirectory] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!error || showSettings) return;
    toast.add({ title: "请求失败", description: error, type: "error" });
    setError("");
  }, [error, showSettings]);

  useEffect(() => {
    const timer = window.setTimeout(() => setShowInitialLoading(true), 500);
    return () => window.clearTimeout(timer);
  }, []);

  const [directoryCacheTTLInput, setDirectoryCacheTTLInput] = useState(String(directoryCacheSettings.ttlMinutes));
  const [directoryCacheMaxSizeInput, setDirectoryCacheMaxSizeInput] = useState(String(directoryCacheSettings.maxSizeMB));

  const [videoMetadataMaxSizeInput, setVideoMetadataMaxSizeInput] = useState("16");
  const [videoMetadataThumbnailOffsetPercentInput, setVideoMetadataThumbnailOffsetPercentInput] = useState("50");
  const [videoCoverMaxSizeInput, setVideoCoverMaxSizeInput] = useState("16");


  const [videoSnapshotMaxSizeInput, setVideoSnapshotMaxSizeInput] = useState("512");

  const [playbackMaxSizeInput, setPlaybackMaxSizeInput] = useState("16");
  const [mobileLongPressRateInput, setMobileLongPressRateInput] = useState("3");
  const [fullscreenHUDEnabledInput, setFullscreenHUDEnabledInput] = useState(false);
  const [fullscreenHUDSideOffsetInput, setFullscreenHUDSideOffsetInput] = useState("0");
  const [fullscreenHUDToggleSaving, setFullscreenHUDToggleSaving] = useState(false);
  const [defaultMutedSaving, setDefaultMutedSaving] = useState(false);
  const [remainingTimeSaving, setRemainingTimeSaving] = useState(false);
  const fileSortSaveQueue = useRef<{ running: boolean; pending: FileSort | null }>({ running: false, pending: null });
  const directoryRequestId = useRef(0);
  const openContextMenuPath = useRef("");
  const coverPreviewRef = useRef<VideoCoverPreviewHandle>(null);
  const directoryRequest = useRef<ReturnType<typeof AppService.ListDirectory> | null>(null);
  const directoryAbortController = useRef<AbortController | null>(null);
  const videoMetadataAbortController = useRef<AbortController | null>(null);
  const directoryScrollViewportRef = useRef<HTMLDivElement | null>(null);
  const breadcrumbScrollRef = useRef<HTMLElement | null>(null);
  const initialBrowseSession = useRef(createAccountBrowseSession());
  const accountBrowseSessions = useRef<Record<WebDAVAccountID, AccountBrowseSession>>({});
  const activeBrowseAccountID = useRef<WebDAVAccountID>("");
  const directoryScrollPositions = useRef(initialBrowseSession.current.scrollPositions);
  const pendingDirectoryScrollRestore = useRef<{ path: string; scrollTop: number } | null>(null);
  const currentPathRef = useRef("/");
  const directoryBackHistory = useRef(initialBrowseSession.current.backHistory);
  const directoryForwardHistory = useRef(initialBrowseSession.current.forwardHistory);
  const videoMetadataReloadNeeded = useRef(false);
  const directoryCache = useRef(initialBrowseSession.current.directoryCache);
  const directoryCacheSettingsRef = useRef(directoryCacheSettings);

  const pointBrowseRefsAtAccount = useCallback((provider: WebDAVAccountID) => {
    const session = accountBrowseSessions.current[provider] ?? createAccountBrowseSession(loadLastDirectoryPath(provider));
    accountBrowseSessions.current[provider] = session;
    activeBrowseAccountID.current = provider;
    directoryCache.current = session.directoryCache;
    directoryScrollPositions.current = session.scrollPositions;
    directoryBackHistory.current = session.backHistory;
    directoryForwardHistory.current = session.forwardHistory;
    currentPathRef.current = session.currentPath;
    return session;
  }, []);

  const rememberActiveBrowsePath = useCallback((remotePath: string) => {
    const provider = activeBrowseAccountID.current;
    if (!provider) return;
    const normalized = normalizePath(remotePath);
    const session = accountBrowseSessions.current[provider];
    if (session) session.currentPath = normalized;
    saveLastDirectoryPath(provider, normalized);
  }, []);

  const refreshAccountBrowseStats = useCallback((settings = directoryCacheSettingsRef.current) => {
    const next: Record<WebDAVAccountID, AccountBrowseStats> = {};
    for (const [provider, session] of Object.entries(accountBrowseSessions.current)) {
      next[provider] = {
        directoryCache: pruneDirectoryCache(session.directoryCache, settings),
        scrollPositions: session.scrollPositions.size,
        backHistory: session.backHistory.length,
        forwardHistory: session.forwardHistory.length,
      };
    }
    setAccountBrowseStats(next);
  }, []);

  const syncBackendState = useCallback((nextState: AppState) => {
    setState(nextState);
    setVideoMetadataMaxSizeInput(String(nextState.videoMetadataMaxSizeMB));
    setVideoMetadataThumbnailOffsetPercentInput(String(nextState.videoMetadataThumbnailOffsetPercent));
    setVideoCoverMaxSizeInput(String(nextState.videoCoverMaxSizeMB));
    setVideoSnapshotMaxSizeInput(String(nextState.videoSnapshotMaxSizeMB));
    setPlaybackMaxSizeInput(String(nextState.playbackMaxSizeMB));
    setMobileLongPressRateInput(String(nextState.mobileLongPressRate));
    setFullscreenHUDEnabledInput(nextState.fullscreenHudEnabled);
    setFullscreenHUDSideOffsetInput(String(nextState.fullscreenHudSideOffsetPx));
  }, []);

  useEffect(() => {
    AppService.GetState()
      .then((nextState) => {
        syncBackendState(nextState);
        if (nextState.activeAccountId) {
          if (nextState.connected) setLoading(true);
          const session = pointBrowseRefsAtAccount(nextState.activeAccountId);
          setCurrentPath(session.currentPath);
        }
      })
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setRestoringSession(false));
  }, [pointBrowseRefsAtAccount, syncBackendState]);

  useEffect(
    () => () => {
      directoryRequest.current?.cancel("component unmounted");
      directoryAbortController.current?.abort();
      videoMetadataAbortController.current?.abort();
    },
    [],
  );

  useLayoutEffect(() => {
    if (loading) return;
    const pending = pendingDirectoryScrollRestore.current;
    if (!pending || pending.path !== currentPath) return;
    const viewport = directoryScrollViewportRef.current;
    if (!viewport) return;
    viewport.scrollTop = pending.scrollTop;
    pendingDirectoryScrollRestore.current = null;
  }, [currentPath, entries, loading]);

  useLayoutEffect(() => {
    let settleFrame = 0;
    const layoutFrame = window.requestAnimationFrame(() => {
      const breadcrumb = breadcrumbScrollRef.current;
      if (!breadcrumb) return;

      breadcrumb.scrollLeft = Math.max(0, breadcrumb.scrollWidth - breadcrumb.clientWidth);

      settleFrame = window.requestAnimationFrame(() => {
        const settledBreadcrumb = breadcrumbScrollRef.current;
        if (!settledBreadcrumb) return;
        settledBreadcrumb.scrollLeft = Math.max(
          0,
          settledBreadcrumb.scrollWidth - settledBreadcrumb.clientWidth,
        );
      });
    });

    return () => {
      window.cancelAnimationFrame(layoutFrame);
      if (settleFrame) window.cancelAnimationFrame(settleFrame);
    };
  }, [currentPath]);

  const getCachedDirectory = useCallback((remotePath: string) => {
    const now = Date.now();
    const cache = directoryCache.current;
    pruneDirectoryCache(cache, directoryCacheSettingsRef.current, now);
    const item = cache.get(remotePath);
    if (!item) return null;
    item.lastAccess = now;
    return item.entries;
  }, []);

  const cacheDirectory = useCallback((remotePath: string, sourceEntries: FileEntry[]) => {
    const now = Date.now();
    const cachedEntries = sourceEntries.slice();
    directoryCache.current.set(remotePath, {
      entries: cachedEntries,
      cachedAt: now,
      lastAccess: now,
      sizeBytes: estimateDirectoryCacheSize(remotePath, cachedEntries),
    });
    pruneDirectoryCache(directoryCache.current, directoryCacheSettingsRef.current, now);
  }, []);

  const rememberDirectoryScrollPosition = useCallback((remotePath: string, scrollTop: number) => {
    const cache = directoryScrollPositions.current;
    cache.delete(remotePath);
    cache.set(remotePath, scrollTop);
    while (cache.size > DIRECTORY_SCROLL_POSITION_CACHE_LIMIT) {
      const oldestPath = cache.keys().next().value as string | undefined;
      if (oldestPath === undefined) break;
      cache.delete(oldestPath);
    }
  }, []);

  const getDirectoryScrollPosition = useCallback((remotePath: string) => {
    const cache = directoryScrollPositions.current;
    const scrollTop = cache.get(remotePath);
    if (scrollTop === undefined) return 0;
    cache.delete(remotePath);
    cache.set(remotePath, scrollTop);
    return scrollTop;
  }, []);

  const saveGeneratedVideoMetadata = useCallback(async (entry: FileEntry, metadata: VideoMediaMetadata, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (!hasCompleteVideoMediaMetadata(metadata)) throw new Error("视频元信息不完整");
    await withCancellableRequest(signal, () => AppService.SaveVideoMetadata(
      entry.path, entry.modifiedAt, metadata.width, metadata.height, metadata.frameRate,
    ));
    signal.throwIfAborted();
    return metadata;
  }, []);

  const generateAndCacheVideoMetadata = useCallback(async (entry: FileEntry, signal: AbortSignal) => {
    return withTimeout(signal, 10_000, async signal => {
      const playbackURL = await withCancellableRequest(signal, () => AppService.GetPlaybackURL(entry.path, entry.modifiedAt, entry.size));
      const metadata = await analyzeVideoMetadata(playbackURL, entry.size, signal);
      return saveGeneratedVideoMetadata(entry, metadata, signal);
    });
  }, [saveGeneratedVideoMetadata]);

  const generateAndCacheVideoCover = useCallback(async (entry: FileEntry, signal: AbortSignal) => {
    return withTimeout(signal, 10_000, async signal => {
      const playbackURL = await withCancellableRequest(signal, () => AppService.GetPlaybackURL(entry.path, entry.modifiedAt, entry.size));
      signal.throwIfAborted();
      const thumbnail = await captureVideoThumbnail(playbackURL, state?.videoMetadataThumbnailOffsetPercent ?? 50, signal, entry.size);
      signal.throwIfAborted();
      await withCancellableRequest(signal, () => AppService.SaveVideoCover(entry.path, entry.modifiedAt, thumbnail.dataUrl));
      return thumbnail.dataUrl;
    });
  }, [state?.videoMetadataThumbnailOffsetPercent]);

  const readDirectoryPreviewCache = useCallback((entries: FileEntry[], signal: AbortSignal) =>
    prepareCachedDirectoryPreviews(entries.filter(isVideo), signal, async (videos, taskSignal) =>
      (await withCancellableRequest(taskSignal, () => AppService.GetVideoPreviews(videos))) ?? [],
    ), []);

  const startThumbnailLoading = useCallback((sourceEntries: FileEntry[], requestId: number, prepared?: CachedVideoPreview[]) => {
    videoMetadataAbortController.current?.abort();
    const controller = new AbortController();
    videoMetadataAbortController.current = controller;
    const videos = sourceEntries.filter(entry => isVideo(entry) && (prepared !== undefined || !thumbnailImagesRef.current[entry.path] || !hasCompleteVideoMediaMetadata(videoMetadataByPathRef.current[entry.path])));

    const current = () => !controller.signal.aborted && requestId === directoryRequestId.current;
    const run = () => void loadDirectoryVideoPreviews(videos, controller.signal, {
      loadCached: (entries, signal) => prepared !== undefined ? Promise.resolve(prepared) : readDirectoryPreviewCache(entries, signal),
      onCached: (previews) => {
        if (!current() || prepared !== undefined) return;
        const metadata: Record<string, VideoMediaMetadata> = {};
        const covers: Record<string, string> = {};
        for (const preview of previews) {
          if (preview.metadata.found) metadata[preview.path] = preview.metadata;
          if (preview.cover) covers[preview.path] = preview.cover;
        }
        setVideoMetadataByPath((value) => ({ ...value, ...metadata }));
        setThumbnailImages((value) => ({ ...value, ...covers }));
      },
      generateMetadata: generateAndCacheVideoMetadata,
      generateCover: generateAndCacheVideoCover,
      concurrency: 2,
      prioritize: entries => {
        const viewport = directoryScrollViewportRef.current;
        if (!viewport) return entries;
        const bounds = viewport.getBoundingClientRect();
        const visiblePaths = new Set<string>();
        for (const row of viewport.querySelectorAll<HTMLElement>("[data-preview-path]")) {
          const rect = row.getBoundingClientRect();
          if (rect.top >= bounds.bottom) break;
          if (rect.bottom > bounds.top && row.dataset.previewPath) visiblePaths.add(row.dataset.previewPath);
        }
        return [...entries.filter(entry => visiblePaths.has(entry.path)), ...entries.filter(entry => !visiblePaths.has(entry.path))];
      },
      onMetadata: (entry, metadata) => {
        if (current()) setVideoMetadataByPath((value) => ({ ...value, [entry.path]: metadata }));
      },
      onCover: (entry, cover) => {
        if (current()) setThumbnailImages((value) => ({ ...value, [entry.path]: cover }));
      },
    }).catch(() => { /* 缓存读取失败不影响目录浏览，切换目录会重新读取。 */ });
    // 首次列表提交之后再读取可见项位置，避免使用前一目录的 DOM 对后台任务排序。
    if (prepared !== undefined) requestAnimationFrame(() => { if (current()) requestAnimationFrame(() => { if (current()) run(); }); });
    else run();
  }, [generateAndCacheVideoMetadata, generateAndCacheVideoCover, readDirectoryPreviewCache]);

  const refreshVideoMetadata = useCallback(async (entry: FileEntry) => {
    if (!isVideo(entry) || refreshingVideoMetadataPaths.has(entry.path)) return;

    setRefreshingVideoMetadataPaths((current) => {
      const next = new Set(current);
      next.add(entry.path);
      return next;
    });
    const requestId = directoryRequestId.current;
    const controller = new AbortController();

    try {
      const generated = await generateAndCacheVideoMetadata(entry, controller.signal);
      if (requestId === directoryRequestId.current) {
        setVideoMetadataByPath((current) => ({ ...current, [entry.path]: generated }));
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        toast.add({ title: "刷新元信息失败", description: errorMessage(err), type: "error" });
      }
    } finally {
      setRefreshingVideoMetadataPaths((current) => {
        const next = new Set(current);
        next.delete(entry.path);
        return next;
      });
    }
  }, [generateAndCacheVideoMetadata, refreshingVideoMetadataPaths]);

  const refreshVideoCover = useCallback(async (entry: FileEntry) => {
    if (!isVideo(entry) || refreshingVideoCoverPaths.has(entry.path)) return;
    setRefreshingVideoCoverPaths((current) => new Set(current).add(entry.path));
    const requestId = directoryRequestId.current;
    const controller = new AbortController();
    try {
      const image = await generateAndCacheVideoCover(entry, controller.signal);
      if (requestId === directoryRequestId.current) {
        setThumbnailImages((current) => ({ ...current, [entry.path]: image }));
      }
    } catch (err) {
      toast.add({ title: "刷新封面失败", description: errorMessage(err), type: "error" });
    } finally {
      setRefreshingVideoCoverPaths((current) => {
        const next = new Set(current);
        next.delete(entry.path);
        return next;
      });
    }
  }, [generateAndCacheVideoCover, refreshingVideoCoverPaths]);

  const loadDirectory = useCallback(async (targetPath: string, forceRefresh = false, restoredSession?: AccountBrowseSession) => {
    const normalized = normalizePath(targetPath);
    const refreshingSameDirectory = forceRefresh && normalized === currentPathRef.current;
    const requestId = ++directoryRequestId.current;
    const viewport = directoryScrollViewportRef.current;
    if (viewport && !restoredSession) {
      rememberDirectoryScrollPosition(currentPathRef.current, viewport.scrollTop);
    }
    directoryRequest.current?.cancel("directory changed");
    directoryRequest.current = null;
    directoryAbortController.current?.abort();
    videoMetadataAbortController.current?.abort();
    const controller = new AbortController();
    directoryAbortController.current = controller;
    const current = () => requestId === directoryRequestId.current && !controller.signal.aborted;
    setError("");

    const cached = forceRefresh ? null : getCachedDirectory(normalized);
    // 当前目录刷新继续保留原列表；进入新目录则等文件和缓存一起准备完成。
    const previousEntries = refreshingSameDirectory ? entriesRef.current : cached !== null ? restoredSession?.entries ?? [] : [];
    const previousCovers = refreshingSameDirectory ? thumbnailImagesRef.current : cached !== null ? restoredSession?.thumbnailImages ?? {} : {};
    const previousMetadata = refreshingSameDirectory ? videoMetadataByPathRef.current : cached !== null ? restoredSession?.videoMetadataByPath ?? {} : {};
    // 只有实际请求目录才显示加载提示。命中本地目录缓存时保留当前视图，准备好后整体切换。
    setLoading(cached === null);
    setPreparingCachedDirectory(cached !== null);
    if (cached === null || restoredSession) {
      currentPathRef.current = normalized;
      setCurrentPath(normalized);
      if (!refreshingSameDirectory) {
        setEntries([]);
        setThumbnailImages({});
        setVideoMetadataByPath({});
      }
    }
    try {
      let result = cached;
      if (result === null) {
        const request = AppService.ListDirectory(normalized);
        directoryRequest.current = request;
        result = (await request) ?? [];
        if (!current()) return;
        cacheDirectory(normalized, result);
      }
      if (!current()) return;
      const incoming = result.filter((entry) => entry.isDirectory || isVideo(entry));
      const updated = reconcileDirectoryEntries(previousEntries, incoming);
      const retainedPaths = new Set(incoming.filter(entry => !updated.changedMediaPaths.has(entry.path)).map(entry => entry.path));
      const keepMedia = <T,>(values: Record<string, T>) => Object.fromEntries(Object.entries(values).filter(([path]) => retainedPaths.has(path)));
      const covers = keepMedia(previousCovers);
      const metadata = keepMedia(previousMetadata);
      const mediaEntries = incoming.filter(entry => isVideo(entry) && (!covers[entry.path] || !hasCompleteVideoMediaMetadata(metadata[entry.path])));
      const cachedPreviews = await readDirectoryPreviewCache(mediaEntries, controller.signal);
      if (!current()) return;

      // 先合并已存在的内存数据与本地缓存，再一次性提交列表和媒体信息。
      for (const preview of cachedPreviews) {
        if (preview.cover) covers[preview.path] = preview.cover;
        if (preview.metadata.found) metadata[preview.path] = preview.metadata;
      }
      const prepared: CachedVideoPreview[] = mediaEntries.map(entry => ({
        path: entry.path,
        cover: covers[entry.path] ?? "",
        metadata: metadata[entry.path] && hasCompleteVideoMediaMetadata(metadata[entry.path])
          ? { ...metadata[entry.path], found: true }
          : { width: 0, height: 0, frameRate: 0, found: false },
      }));
      if (!refreshingSameDirectory) {
        pendingDirectoryScrollRestore.current = { path: normalized, scrollTop: getDirectoryScrollPosition(normalized) };
      }
      if (restoredSession) {
        restoredSession.entries = updated.entries;
        restoredSession.thumbnailImages = covers;
        restoredSession.videoMetadataByPath = metadata;
      }
      currentPathRef.current = normalized;
      rememberActiveBrowsePath(normalized);
      setCurrentPath(normalized);
      setThumbnailImages(covers);
      setVideoMetadataByPath(metadata);
      setEntries(updated.entries);
      setLoading(false);
      setPreparingCachedDirectory(false);
      startThumbnailLoading(mediaEntries, requestId, prepared);
    } catch (err) {
      if (!current()) return;
      setError(errorMessage(err));
    } finally {
      if (requestId === directoryRequestId.current) {
        directoryRequest.current = null;
        setLoading(false);
        setPreparingCachedDirectory(false);
      }
    }
  }, [cacheDirectory, getCachedDirectory, getDirectoryScrollPosition, readDirectoryPreviewCache, rememberActiveBrowsePath, rememberDirectoryScrollPosition, startThumbnailLoading]);

  const syncDirectoryHistoryState = useCallback(() => {
    setCanGoBack(directoryBackHistory.current.length > 0);
    setCanGoForward(directoryForwardHistory.current.length > 0);
  }, []);

  const completeFileAction = useCallback((action: FileMutationAction, renamedPath?: string) => {
    const session = accountBrowseSessions.current[action.accountID];
    if (!session) return;
    const oldPath = action.entry.path;
    const affected = (value: string) => value === oldPath || value.startsWith(`${oldPath}/`);
    const oldDirectory = parentDirectory(oldPath);
    const newDirectory = renamedPath ? parentDirectory(renamedPath) : null;
    const updateEntries = (source: FileEntry[], directoryPath: string) => {
      const next = source.filter((entry) => entry.path !== oldPath && entry.path !== renamedPath);
      if (renamedPath && directoryPath === newDirectory) next.push({ ...action.entry, path: renamedPath, name: renamedPath.slice(renamedPath.lastIndexOf("/") + 1) });
      return next.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    };
    for (const [key, item] of session.directoryCache) {
      if (affected(key)) session.directoryCache.delete(key);
      else if (key === oldDirectory || key === newDirectory) {
        item.entries = updateEntries(item.entries, key);
        item.sizeBytes = estimateDirectoryCacheSize(key, item.entries);
      }
    }
    const updateMedia = <T,>(source: Record<string, T>) => Object.fromEntries(Object.entries(source).flatMap(([key, value]) => {
      if (!affected(key)) return [[key, value]];
      return renamedPath ? [[renamedPath + key.slice(oldPath.length), value]] : [];
    }));
    session.entries = updateEntries(session.entries, session.currentPath);
    session.thumbnailImages = updateMedia(session.thumbnailImages);
    session.videoMetadataByPath = updateMedia(session.videoMetadataByPath);
    for (const key of session.scrollPositions.keys()) if (affected(key)) session.scrollPositions.delete(key);
    session.backHistory = session.backHistory.filter((key) => !affected(key));
    session.forwardHistory = session.forwardHistory.filter((key) => !affected(key));
    if (activeBrowseAccountID.current === action.accountID && currentPathRef.current === parentDirectory(oldPath)) {
      const requestId = ++directoryRequestId.current;
      directoryRequest.current?.cancel("文件已修改");
      directoryRequest.current = null;
      directoryAbortController.current?.abort();
      videoMetadataAbortController.current?.abort();
      const next = updateEntries(entriesRef.current, currentPathRef.current);
      const covers = updateMedia(thumbnailImagesRef.current);
      const metadata = updateMedia(videoMetadataByPathRef.current);
      entriesRef.current = next;
      thumbnailImagesRef.current = covers;
      videoMetadataByPathRef.current = metadata;
      setEntries(next);
      setThumbnailImages(covers);
      setVideoMetadataByPath(metadata);
      setLoading(false);
      setPreparingCachedDirectory(false);
      directoryBackHistory.current = session.backHistory;
      directoryForwardHistory.current = session.forwardHistory;
      syncDirectoryHistoryState();
      startThumbnailLoading(next.filter((entry) => !covers[entry.path] || !hasCompleteVideoMediaMetadata(metadata[entry.path])), requestId);
    }
    refreshAccountBrowseStats();
  }, [refreshAccountBrowseStats, startThumbnailLoading, syncDirectoryHistoryState]);

  const browseMoveDirectory = useCallback(async (accountID: string, remotePath: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const session = accountBrowseSessions.current[accountID];
    const now = Date.now();
    if (session) {
      pruneDirectoryCache(session.directoryCache, directoryCacheSettingsRef.current, now);
      const cached = session.directoryCache.get(remotePath);
      if (cached) { cached.lastAccess = now; return cached.entries; }
    }
    const request = AppService.ListAccountDirectory(accountID, remotePath);
    const cancel = () => request.cancel("停止选择移动目录");
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      const entries = (await request) ?? [];
      signal.throwIfAborted();
      if (session) {
        session.directoryCache.set(remotePath, { entries, cachedAt: Date.now(), lastAccess: Date.now(), sizeBytes: estimateDirectoryCacheSize(remotePath, entries) });
        pruneDirectoryCache(session.directoryCache, directoryCacheSettingsRef.current);
        refreshAccountBrowseStats();
      }
      return entries;
    } finally { signal.removeEventListener("abort", cancel); }
  }, [refreshAccountBrowseStats]);

  const navigateDirectory = useCallback((targetPath: string) => {
    const normalized = normalizePath(targetPath);
    const current = currentPathRef.current;
    if (normalized === current) return;

    if (isMobile) {
      directoryBackHistory.current.length = 0;
      directoryForwardHistory.current.length = 0;
    } else {
      const back = directoryBackHistory.current;
      back.push(current);
      if (back.length > DIRECTORY_HISTORY_LIMIT) back.shift();
      directoryForwardHistory.current.length = 0;
    }
    syncDirectoryHistoryState();
    void loadDirectory(normalized);
  }, [isMobile, loadDirectory, syncDirectoryHistoryState]);

  const goParentDirectory = useCallback(() => {
    const current = currentPathRef.current;
    if (current === "/") return;
    directoryBackHistory.current.length = 0;
    directoryForwardHistory.current.length = 0;
    syncDirectoryHistoryState();
    void loadDirectory(parentDirectory(current));
  }, [loadDirectory, syncDirectoryHistoryState]);

  const goBackDirectory = useCallback(() => {
    const back = directoryBackHistory.current;
    const target = back.pop();
    if (target === undefined) return;

    const forward = directoryForwardHistory.current;
    forward.push(currentPathRef.current);
    if (forward.length > DIRECTORY_HISTORY_LIMIT) forward.shift();
    syncDirectoryHistoryState();
    void loadDirectory(target);
  }, [loadDirectory, syncDirectoryHistoryState]);

  const goForwardDirectory = useCallback(() => {
    const forward = directoryForwardHistory.current;
    const target = forward.pop();
    if (target === undefined) return;

    const back = directoryBackHistory.current;
    back.push(currentPathRef.current);
    if (back.length > DIRECTORY_HISTORY_LIMIT) back.shift();
    syncDirectoryHistoryState();
    void loadDirectory(target);
  }, [loadDirectory, syncDirectoryHistoryState]);

  const saveActiveBrowseSession = useCallback(() => {
    const provider = activeBrowseAccountID.current;
    if (!provider) return;
    const session = accountBrowseSessions.current[provider];
    if (!session) return;
    const viewport = directoryScrollViewportRef.current;
    if (viewport) {
      rememberDirectoryScrollPosition(currentPathRef.current, viewport.scrollTop);
    }
    session.entries = entries.slice();
    session.thumbnailImages = { ...thumbnailImages };
    session.videoMetadataByPath = { ...videoMetadataByPath };
  }, [entries, rememberDirectoryScrollPosition, thumbnailImages, videoMetadataByPath]);

  const resetAccountBrowseSession = useCallback((provider: WebDAVAccountID) => {
    clearLastDirectoryPath(provider);
    accountBrowseSessions.current[provider] = createAccountBrowseSession();
    if (activeBrowseAccountID.current === provider) {
      pointBrowseRefsAtAccount(provider);
    }
  }, [pointBrowseRefsAtAccount]);

  const restoreAccountBrowseSession = useCallback((provider: WebDAVAccountID) => {
    const session = pointBrowseRefsAtAccount(provider);
    syncDirectoryHistoryState();
    // 与目录导航共用同一批量准备流程，不先渲染缺少媒体缓存的账户列表。
    void loadDirectory(session.currentPath, false, session);
  }, [loadDirectory, pointBrowseRefsAtAccount, syncDirectoryHistoryState]);

  useEffect(() => {
    const handleHistoryMouseButton = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== "mousedown" || showSettings || activeVideo || fileAction) return;
      if (event.button === 3) goBackDirectory();
      else goForwardDirectory();
    };

    window.addEventListener("mousedown", handleHistoryMouseButton, true);
    window.addEventListener("mouseup", handleHistoryMouseButton, true);
    window.addEventListener("auxclick", handleHistoryMouseButton, true);
    return () => {
      window.removeEventListener("mousedown", handleHistoryMouseButton, true);
      window.removeEventListener("mouseup", handleHistoryMouseButton, true);
      window.removeEventListener("auxclick", handleHistoryMouseButton, true);
    };
  }, [activeVideo, fileAction, goBackDirectory, goForwardDirectory, showSettings]);

  useEffect(() => {
    if (!restoringSession && state?.connected) {
      void loadDirectory(currentPath);
    }
    // Wait for the saved active account to restore before the initial directory load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoringSession]);

  const refreshVideoMetadataStats = useCallback(async () => {
    try {
      setVideoMetadataStats(await AppService.GetVideoMetadataCacheStats());
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  const refreshVideoSnapshotStats = useCallback(async () => {
    try {
      setVideoSnapshotStats(await AppService.GetVideoSnapshotCacheStats());
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  const refreshPlaybackProgressStats = useCallback(async () => {
    try {
      setPlaybackProgressStats(await AppService.GetPlaybackProgressStats());
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  const cancelAccountRequests = useCallback((reason: string) => {
    directoryRequest.current?.cancel(reason);
    directoryAbortController.current?.abort();
    videoMetadataAbortController.current?.abort();
    setPreparingCachedDirectory(false);
  }, []);

  const addWebDAVAccount = async (input: WebDAVAccountInput) => {
    if (activeBrowseAccountID.current) saveActiveBrowseSession();
    const nextState = await AppService.AddWebDAVAccount(input.name, input.endpoint, input.username, input.password);
    cancelAccountRequests("account added");
    setVideoDialogOpen(false);
    setActiveVideo(null);
    syncBackendState(nextState);
    const accountID = nextState.activeAccountId;
    if (accountID) {
      resetAccountBrowseSession(accountID);
      restoreAccountBrowseSession(accountID);
    }
    setError("");
    refreshAccountBrowseStats();
  };

  const saveWebDAVAccount = async (input: WebDAVAccountInput) => {
    if (!editingAccount) {
      await addWebDAVAccount(input);
      return;
    }
    const editingActive = state?.activeAccountId === editingAccount.id;
    if (editingActive) saveActiveBrowseSession();
    const nextState = await AppService.UpdateWebDAVAccount(
      editingAccount.id,
      input.name,
      input.endpoint,
      input.username,
      input.password,
    );
    if (editingActive) {
      cancelAccountRequests("account updated");
      setVideoDialogOpen(false);
      setActiveVideo(null);
    }
    resetAccountBrowseSession(editingAccount.id);
    syncBackendState(nextState);
    if (editingActive && nextState.activeAccountId === editingAccount.id) {
      restoreAccountBrowseSession(editingAccount.id);
    }
    setError("");
    refreshAccountBrowseStats();
  };

  const testWebDAVAccount = async (account: WebDAVAccountState) => {
    setTestingAccountIDs((current) => new Set(current).add(account.id));
    try {
      await AppService.TestWebDAVAccount(account.id);
      toast.add({ title: `${account.name}：连接正常`, type: "success" });
    } catch (err) {
      toast.add({ title: `${account.name}：连接失败`, description: errorMessage(err), type: "error" });
    } finally {
      setTestingAccountIDs((current) => {
        const next = new Set(current);
        next.delete(account.id);
        return next;
      });
    }
  };

  const switchWebDAVAccount = async (provider: WebDAVAccountID) => {
    if (!state || state.activeAccountId === provider) return;

    saveActiveBrowseSession();
    try {
      const nextState = await AppService.SwitchWebDAVAccount(provider);
      cancelAccountRequests("account switched");
      setVideoDialogOpen(false);
      setActiveVideo(null);
      syncBackendState(nextState);
      restoreAccountBrowseSession(provider);
      setError("");
      refreshAccountBrowseStats();
    } catch (err) {
      toast.add({ title: "切换失败", description: errorMessage(err), type: "error" });
    }
  };

  const removeWebDAVAccount = async (account: WebDAVAccountState) => {
    const removingActive = state?.activeAccountId === account.id;
    if (removingActive) {
      saveActiveBrowseSession();
    }
    let nextState: AppState;
    try {
      nextState = await AppService.RemoveWebDAVAccount(account.id);
    } catch (err) {
      toast.add({ title: "删除失败", description: errorMessage(err), type: "error" });
      return;
    }
    if (removingActive) {
      cancelAccountRequests("account removed");
      setVideoDialogOpen(false);
      setActiveVideo(null);
    }
    delete accountBrowseSessions.current[account.id];
    clearLastDirectoryPath(account.id);
    syncBackendState(nextState);
    setError("");
    if (nextState.connected) {
      if (removingActive && nextState.activeAccountId) {
        restoreAccountBrowseSession(nextState.activeAccountId);
      }
    } else {
      const emptySession = createAccountBrowseSession();
      initialBrowseSession.current = emptySession;
      activeBrowseAccountID.current = "";
      directoryCache.current = emptySession.directoryCache;
      directoryScrollPositions.current = emptySession.scrollPositions;
      directoryBackHistory.current = emptySession.backHistory;
      directoryForwardHistory.current = emptySession.forwardHistory;
      currentPathRef.current = "/";
      setEntries([]);
      setThumbnailImages({});
      setVideoMetadataByPath({});
      setCurrentPath("/");
      syncDirectoryHistoryState();
    }
    refreshAccountBrowseStats();
  };

  const activateVideoEntry = async (entry: FileEntry) => {
    const [url, progress] = await Promise.all([
      AppService.GetPlaybackURL(entry.path, entry.modifiedAt, entry.size),
      AppService.GetPlaybackProgress(entry.path).catch(() => null),
    ]);
    setActiveVideo({
      size: entry.size,
      name: entry.name,
      path: entry.path,
      modifiedAt: entry.modifiedAt,
      url,
      resumePosition: progress?.found ? progress.position : 0,
    });
    setVideoDialogOpen(true);
  };

  const openEntry = async (entry: FileEntry) => {
    if (entry.isDirectory) {
      navigateDirectory(entry.path);
      return;
    }
    if (!isVideo(entry)) return;
    try {
      videoMetadataAbortController.current?.abort();
      await activateVideoEntry(entry);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const closeVideo = () => {
    setVideoDialogOpen(false);
  };

  const closeSettings = useCallback(() => {
    setShowSettings(false);
    if (videoMetadataReloadNeeded.current) {
      videoMetadataReloadNeeded.current = false;
      void loadDirectory(currentPathRef.current);
    }
  }, [loadDirectory]);

  const persistPlaybackProgress = useCallback((remotePath: string, position: number, duration: number) => {
    void AppService.SavePlaybackProgress(remotePath, position, duration).catch(() => {
      // Progress persistence must never interrupt playback or closing the player.
    });
  }, []);

  const saveDirectoryCacheSettings = () => {
    const ttlMinutes = Number.parseInt(directoryCacheTTLInput, 10);
    const maxSizeMB = Number.parseInt(directoryCacheMaxSizeInput, 10);
    if (
      !Number.isInteger(ttlMinutes) ||
      ttlMinutes < MIN_DIRECTORY_CACHE_TTL_MINUTES ||
      ttlMinutes > MAX_DIRECTORY_CACHE_TTL_MINUTES
    ) {
      toast.add({
        title: "设置无效",
        description: `文件列表缓存时间必须在 ${MIN_DIRECTORY_CACHE_TTL_MINUTES} 到 ${MAX_DIRECTORY_CACHE_TTL_MINUTES} 分钟之间`,
        type: "error",
      });
      return;
    }
    if (
      !Number.isInteger(maxSizeMB) ||
      maxSizeMB < MIN_DIRECTORY_CACHE_MAX_SIZE_MB ||
      maxSizeMB > MAX_DIRECTORY_CACHE_MAX_SIZE_MB
    ) {
      toast.add({
        title: "设置无效",
        description: `文件列表缓存上限必须在 ${MIN_DIRECTORY_CACHE_MAX_SIZE_MB} 到 ${MAX_DIRECTORY_CACHE_MAX_SIZE_MB} MB 之间`,
        type: "error",
      });
      return;
    }
    const nextSettings = { ttlMinutes, maxSizeMB };
    directoryCacheSettingsRef.current = nextSettings;
    setDirectoryCacheSettings(nextSettings);
    setDirectoryCacheTTLInput(String(ttlMinutes));
    setDirectoryCacheMaxSizeInput(String(maxSizeMB));
    try {
      window.localStorage.setItem(DIRECTORY_CACHE_SETTINGS_KEY, JSON.stringify(nextSettings));
    } catch {
      // The active in-memory settings still apply even when persistence is unavailable.
    }
    refreshAccountBrowseStats(nextSettings);
  };

  const clearDirectoryCache = (provider: WebDAVAccountID) => {
    accountBrowseSessions.current[provider]?.directoryCache.clear();
    refreshAccountBrowseStats();
  };

  const saveVideoMetadataSettings = async () => {

    const maxSizeMB = Number.parseInt(videoMetadataMaxSizeInput, 10);
    if (!Number.isFinite(maxSizeMB)) {
      toast.add({ title: "设置无效", description: "请输入有效的视频元信息缓存设置", type: "error" });
      return;
    }
    try {
      const nextState = await AppService.SetVideoMetadataSettings(maxSizeMB);
      setState(nextState);
      setVideoMetadataMaxSizeInput(String(nextState.videoMetadataMaxSizeMB));
      await refreshVideoMetadataStats();
    } catch (err) {
      toast.add({ title: "保存失败", description: errorMessage(err), type: "error" });
    }
  };

  const clearVideoMetadataCache = async () => {
    try {
      setVideoMetadataStats(await AppService.ClearVideoMetadataCache());
      setVideoMetadataByPath({});
      for (const session of Object.values(accountBrowseSessions.current)) session.videoMetadataByPath = {};
      videoMetadataReloadNeeded.current = true;
    } catch (err) {
      toast.add({ title: "清空失败", description: errorMessage(err), type: "error" });
    }
  };

  const saveVideoCoverSettings = async () => {
    if (!state) return;

    const maxSizeMB = Number.parseInt(videoCoverMaxSizeInput, 10);
    const offsetPercent = Number.parseInt(videoMetadataThumbnailOffsetPercentInput, 10);
    if (!Number.isInteger(offsetPercent) || offsetPercent < 0 || offsetPercent > 100) {
      toast.add({ title: "设置无效", description: "封面截帧位置必须在 0% 到 100% 之间", type: "error" });
      return;
    }
    if (!Number.isInteger(maxSizeMB) || maxSizeMB < 1 || maxSizeMB > 10240) {
      toast.add({ title: "设置无效", description: "视频封面缓存上限必须在 1 到 10240 MB 之间", type: "error" });
      return;
    }
    try {
      const previousOffset = state.videoMetadataThumbnailOffsetPercent;
      const nextState = await AppService.SetVideoCoverSettings(maxSizeMB, offsetPercent);
      setState(nextState);
      setVideoCoverMaxSizeInput(String(nextState.videoCoverMaxSizeMB));
      setVideoMetadataThumbnailOffsetPercentInput(String(nextState.videoMetadataThumbnailOffsetPercent));
      if (previousOffset !== offsetPercent) {
        setThumbnailImages({});
        for (const session of Object.values(accountBrowseSessions.current)) session.thumbnailImages = {};
        videoMetadataReloadNeeded.current = true;
      }
      await refreshVideoSnapshotStats();
    } catch (err) {
      toast.add({ title: "保存失败", description: errorMessage(err), type: "error" });
    }
  };

  const saveVideoSnapshotSettings = async () => {
    if (!state) return;

    const maxSizeMB = Number.parseInt(videoSnapshotMaxSizeInput, 10);
    if (!Number.isInteger(maxSizeMB) || maxSizeMB < 64 || maxSizeMB > 10240) {
      toast.add({ title: "设置无效", description: "视频关键帧缓存上限必须在 64 到 10240 MB 之间", type: "error" });
      return;
    }
    try {
      const nextState = await AppService.SetVideoSnapshotSettings(maxSizeMB);
      setState(nextState);
      setVideoSnapshotMaxSizeInput(String(nextState.videoSnapshotMaxSizeMB));
      await refreshVideoSnapshotStats();
    } catch (err) {
      toast.add({ title: "保存失败", description: errorMessage(err), type: "error" });
    }
  };

  const clearVideoCoverCache = async () => {
    try {
      setVideoSnapshotStats(await AppService.ClearVideoCoverCache());
      setThumbnailImages({});
      for (const session of Object.values(accountBrowseSessions.current)) session.thumbnailImages = {};
      videoMetadataReloadNeeded.current = true;
    } catch (err) {
      toast.add({ title: "清空失败", description: errorMessage(err), type: "error" });
    }
  };

  const clearVideoKeyframeCache = async () => {
    try {
      setVideoSnapshotStats(await AppService.ClearVideoKeyframeCache());
    } catch (err) {
      toast.add({ title: "清空失败", description: errorMessage(err), type: "error" });
    }
  };

  const savePlaybackProgressSettings = async () => {

    const maxSizeMB = Number.parseInt(playbackMaxSizeInput, 10);
    if (!Number.isInteger(maxSizeMB) || maxSizeMB < 1 || maxSizeMB > 1024) {
      toast.add({ title: "设置无效", description: "播放进度存储上限必须在 1 到 1024 MB 之间", type: "error" });
      return;
    }
    try {
      const nextState = await AppService.SetPlaybackProgressSettings(maxSizeMB);
      setState(nextState);
      setPlaybackMaxSizeInput(String(nextState.playbackMaxSizeMB));
      await refreshPlaybackProgressStats();
    } catch (err) {
      toast.add({ title: "保存失败", description: errorMessage(err), type: "error" });
    }
  };

  const setFullscreenHUDEnabled = async (enabled: boolean) => {
    if (!state || fullscreenHUDToggleSaving || enabled === state.fullscreenHudEnabled) return;

    setFullscreenHUDToggleSaving(true);

    try {
      const nextState = await AppService.SetFullscreenHUDSettings(enabled, state.fullscreenHudSideOffsetPx);
      syncBackendState(nextState);
    } catch (err) {
      toast.add({ title: "切换顶部信息失败", description: errorMessage(err), type: "error" });
    } finally {
      setFullscreenHUDToggleSaving(false);
    }
  };

  const saveDefaultMuted = async (muted: boolean) => {
    if (!state || defaultMutedSaving || muted === state.defaultMuted) return;
    setDefaultMutedSaving(true);
    try {
      const nextState = await AppService.SetDefaultMuted(muted);
      setState(nextState);
    } catch (err) {
      toast.add({ title: "保存失败", description: errorMessage(err), type: "error" });
    } finally {
      setDefaultMutedSaving(false);
    }
  };

  const saveShowRemainingTime = async (show: boolean) => {
    if (!state || remainingTimeSaving || show === state.showRemainingTime) return;
    setRemainingTimeSaving(true);
    try {
      setState(await AppService.SetShowRemainingTime(show));
    } catch (err) {
      toast.add({ title: "保存失败", description: errorMessage(err), type: "error" });
    } finally {
      setRemainingTimeSaving(false);
    }
  };

  const saveMobileLongPressRate = async () => {
    if (!state) return;
    const rate = Number.parseFloat(mobileLongPressRateInput);
    if (!Number.isFinite(rate) || rate < 1 || rate > 8) {
      toast.add({ title: "设置无效", description: "长按倍速必须在 1 到 8 倍之间", type: "error" });
      return;
    }
    try {
      const nextState = await AppService.SetMobileLongPressRate(rate);
      syncBackendState(nextState);
    } catch (err) {
      toast.add({ title: "保存失败", description: errorMessage(err), type: "error" });
    }
  };

  const saveFullscreenHUDSettings = async () => {
    if (!state) return;
    const offsetPX = Number.parseInt(fullscreenHUDSideOffsetInput, 10);
    if (!Number.isInteger(offsetPX) || offsetPX < 0 || offsetPX > 200) {
      toast.add({ title: "设置无效", description: "全屏信息左右偏移必须在 0 到 200 px 之间", type: "error" });
      return;
    }
    try {
      const nextState = await AppService.SetFullscreenHUDSettings(state.fullscreenHudEnabled, offsetPX);
      syncBackendState(nextState);
    } catch (err) {
      toast.add({ title: "保存失败", description: errorMessage(err), type: "error" });
    }
  };

  const clearPlaybackProgress = async () => {
    try {
      setPlaybackProgressStats(await AppService.ClearPlaybackProgress());
    } catch (err) {
      toast.add({ title: "清空失败", description: errorMessage(err), type: "error" });
    }
  };

  const openStorageDirectory = async () => {
    try {
      await AppService.OpenStorageDirectory();
    } catch (err) {
      toast.add({ title: "打开目录失败", description: errorMessage(err), type: "error" });
    }
  };

  useEffect(() => {
    if (!isAndroid) return;

    const backWindow = window as Window & {
      __drivePlayerHandleBack?: () => boolean;
      __drivePlayerExitFullscreen?: () => boolean;
    };
    backWindow.__drivePlayerHandleBack = () => {
      if (coverPreviewRef.current?.close()) return true;
      if (fileAction) {
        fileActionDialogRef.current?.close();
        return true;
      }
      if (deleteDialogOpen) {
        setDeleteDialogOpen(false);
        return true;
      }
      if (videoDialogOpen && backWindow.__drivePlayerExitFullscreen?.()) return true;
      if (videoDialogOpen) {
        closeVideo();
        return true;
      }
      if (accountDialogOpen) {
        setAccountDialogOpen(false);
        return true;
      }
      if (showSettings) {
        closeSettings();
        return true;
      }
      if (currentPathRef.current !== "/") {
        goParentDirectory();
        return true;
      }
      return false;
    };

    return () => {
      delete backWindow.__drivePlayerHandleBack;
    };
  }, [accountDialogOpen, closeSettings, deleteDialogOpen, fileAction, goParentDirectory, isAndroid, showSettings, videoDialogOpen]);

  const pathParts = useMemo(() => breadcrumbs(currentPath), [currentPath]);
  const fileSort = normalizeFileSort(state?.fileSort);
  const visibleEntries = useMemo(
    () => sortFileEntries(entries.filter((entry) => entry.isDirectory || isVideo(entry)), fileSort),
    [entries, fileSort],
  );
  const directoryVideos = useMemo(() => visibleEntries.filter(isVideo), [visibleEntries]);
  const saveFileSort = async (value: FileSort) => {
    const queue = fileSortSaveQueue.current;
    if (value === fileSort && !queue.running) return;
    // 排序立即生效，保存串行执行并合并快速切换的目标，不禁用菜单。
    setState(current => current ? { ...current, fileSort: value } : current);
    queue.pending = value;
    if (queue.running) return;
    queue.running = true;
    let saved = fileSort;
    try {
      while (queue.pending !== null) {
        const next = queue.pending;
        queue.pending = null;
        try {
          saved = normalizeFileSort((await AppService.SetFileSort(next)).fileSort);
        } catch (error) {
          if (queue.pending === null)
            toast.add({ title: "保存失败", description: errorMessage(error), type: "error" });
        }
      }
      setState(current => current && current.fileSort !== saved ? { ...current, fileSort: saved } : current);
    } finally {
      queue.running = false;
    }
  };

  if (restoringSession || !state) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        {showInitialLoading && <LoaderCircle className="size-7 animate-spin text-muted-foreground" />}
      </div>
    );
  }

  const accounts = state.accounts ?? [];

  if (!state.connected) {
    return (
      <EmptyAccountView
        onAdd={addWebDAVAccount}
        initialError={error}
      />
    );
  }

  const directoryCacheSettingsChanged =
    Number.parseInt(directoryCacheTTLInput, 10) !== directoryCacheSettings.ttlMinutes ||
    Number.parseInt(directoryCacheMaxSizeInput, 10) !== directoryCacheSettings.maxSizeMB;
  const videoMetadataSettingsChanged =
    Number.parseInt(videoMetadataMaxSizeInput, 10) !== state.videoMetadataMaxSizeMB;
  const videoCoverSettingsChanged =
    Number.parseInt(videoCoverMaxSizeInput, 10) !== state.videoCoverMaxSizeMB ||
    Number.parseInt(videoMetadataThumbnailOffsetPercentInput, 10) !== state.videoMetadataThumbnailOffsetPercent;
  const videoSnapshotSettingsChanged =
    Number.parseInt(videoSnapshotMaxSizeInput, 10) !== state.videoSnapshotMaxSizeMB;
  const playbackProgressSettingsChanged =
    Number.parseInt(playbackMaxSizeInput, 10) !== state.playbackMaxSizeMB;
  const mobileLongPressRateChanged =
    Number.parseFloat(mobileLongPressRateInput) !== state.mobileLongPressRate;
  const fullscreenHUDSettingsChanged =
    Number.parseInt(fullscreenHUDSideOffsetInput, 10) !== state.fullscreenHudSideOffsetPx;

  return (
    <div className="app-shell">
      <DirectoryHeader
        isMobile={isMobile}
        accounts={accounts}
        activeAccountId={state.activeAccountId}
        onAccountChange={(value) => void switchWebDAVAccount(value)}
        fileSort={fileSort}
        onFileSortChange={(value) => void saveFileSort(value)}
        loading={loading}
        refreshing={loading && visibleEntries.length > 0}
        onRefresh={() => void loadDirectory(currentPath, true)}
        onSettings={() => {
          setShowSettings(true);
          refreshAccountBrowseStats();
          void refreshVideoMetadataStats();
          void refreshVideoSnapshotStats();
          void refreshPlaybackProgressStats();
        }}
      />

      <Separator />

      <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <div className="flex min-h-0 flex-1 flex-col">
              <div className="shrink-0 border-b px-3 py-1.5 sm:px-6">
                <div className="flex min-w-0 items-center gap-2">
                  {!isMobile && (
                    <>
                      <Button
                        variant="outline"
                        size="icon"
                        disabled={!canGoBack}
                        onClick={goBackDirectory}
                        aria-label="后退"
                      >
                        <ArrowLeft />
                      </Button>
                      <Button
                        variant="outline"
                        size="icon"
                        disabled={!canGoForward}
                        onClick={goForwardDirectory}
                        aria-label="前进"
                      >
                        <ArrowRight />
                      </Button>
                    </>
                  )}
                  <Breadcrumb
                    ref={breadcrumbScrollRef}
                    className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden overscroll-x-contain px-1"
                  >
                    <BreadcrumbList className="w-max min-w-full flex-nowrap whitespace-nowrap">
                      <BreadcrumbItem className="shrink-0">
                        {currentPath === "/" ? (
                          <BreadcrumbPage className="whitespace-nowrap">根目录</BreadcrumbPage>
                        ) : (
                          <BreadcrumbLink
                            className="whitespace-nowrap"
                            render={<button type="button" />}
                            onClick={() => navigateDirectory("/")}
                          >
                            根目录
                          </BreadcrumbLink>
                        )}
                      </BreadcrumbItem>
                      {pathParts.map((part, index) => (
                        <Fragment key={part.path}>
                          <BreadcrumbSeparator className="shrink-0" />
                          <BreadcrumbItem className="shrink-0">
                            {index === pathParts.length - 1 ? (
                              <BreadcrumbPage className="whitespace-nowrap">{part.name}</BreadcrumbPage>
                            ) : (
                              <BreadcrumbLink
                                className="whitespace-nowrap"
                                render={<button type="button" />}
                                onClick={() => navigateDirectory(part.path)}
                              >
                                {part.name}
                              </BreadcrumbLink>
                            )}
                          </BreadcrumbItem>
                        </Fragment>
                      ))}
                    </BreadcrumbList>
                  </Breadcrumb>
                </div>
              </div>

              <div className="relative flex min-h-0 flex-1 flex-col">
                {!isMobile && (
                  <Table className="table-fixed">
                    <colgroup>
                      <col />
                      {directoryVideos.length > 0 && <col className="w-28" />}
                      {directoryVideos.length > 0 && <col className="w-44" />}
                      <col className="w-48" />
                    </colgroup>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="px-3 sm:px-4">名称</TableHead>
                        {directoryVideos.length > 0 && <TableHead className="px-3 sm:px-4">大小</TableHead>}
                        {directoryVideos.length > 0 && <TableHead className="px-3 sm:px-4">画质</TableHead>}
                        <TableHead className="px-3 sm:px-4">修改时间</TableHead>
                      </TableRow>
                    </TableHeader>
                  </Table>
                )}
                <VideoCoverPreview width={state.coverPreviewWidth} isMobile={isMobile} closeRef={coverPreviewRef}>
                <ScrollArea viewportRef={directoryScrollViewportRef} className="min-h-0 flex-1">
                  <Table className="table-fixed">
                    <colgroup>
                      <col />
                      {!isMobile && directoryVideos.length > 0 && <col className="w-28" />}
                      {!isMobile && directoryVideos.length > 0 && <col className="w-44" />}
                      {!isMobile && <col className="w-48" />}
                    </colgroup>
                    <TableBody>
                      {visibleEntries.map((entry) => {
                          const mediaMetadata = videoMetadataByPath[entry.path];
                          const thumbnailDataURL = thumbnailImages[entry.path];
                          const metadataReady = Boolean(
                            hasCompleteVideoMediaMetadata(mediaMetadata),
                          );
                          const refreshingMetadata = !entry.isDirectory && refreshingVideoMetadataPaths.has(entry.path);
                          const refreshingCover = !entry.isDirectory && refreshingVideoCoverPaths.has(entry.path);
                          const metadataContent = (
                            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5" aria-busy={refreshingMetadata}>
                              <span className="min-w-0 truncate">{metadataReady ? formatVideoMediaMetadata(mediaMetadata) : "\u00a0"}</span>
                              {refreshingMetadata && <Spinner className="shrink-0" aria-label="正在刷新元信息" />}
                            </span>
                          );
                          const row = (
                            <TableRow
                              className="cursor-pointer active:bg-muted/70 data-pressed:bg-muted/70"
                              data-preview-path={entry.path}
                              onClick={() => {
                                if (openContextMenuPath.current === entry.path) return;
                                void openEntry(entry);
                              }}
                            >
                              <TableCell colSpan={!isMobile && entry.isDirectory && directoryVideos.length > 0 ? 3 : 1} className="px-3 py-2 sm:px-4">
                                <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                                  {entry.isDirectory ? <div className="flex size-6 shrink-0 items-center justify-center">
                                      <Folder className="size-5" />
                                  </div> : <VideoCover src={thumbnailDataURL} name={entry.name} refreshing={refreshingCover} previewWidth={state.coverPreviewWidth} isMobile={isMobile} canPreview={() => !openContextMenuPath.current} />}
                                  <div className="min-w-0 flex-1">
                                    <TruncatedName name={entry.name} lines={state.titleLines} className="font-medium" />
                                    {isMobile && !entry.isDirectory && (
                                      <div className="mt-1 flex min-w-0 items-center gap-2.5 text-xs text-muted-foreground">
                                        <span className="flex min-w-0 flex-1 items-center gap-2.5">
                                          <span className="shrink-0">{formatSize(entry.size)}</span>
                                          {(metadataReady || refreshingMetadata) && metadataContent}
                                        </span>
                                        <span className="shrink-0">{formatDate(entry.modifiedAt)}</span>
                                      </div>
                                    )}
                                  </div>
                                  {isMobile && entry.isDirectory && (
                                    <span className="shrink-0 text-xs text-muted-foreground">{formatDate(entry.modifiedAt)}</span>
                                  )}
                                </div>
                              </TableCell>
                              {!isMobile && !entry.isDirectory && (
                                <TableCell className="px-3 py-2 text-muted-foreground sm:px-4">
                                  {formatSize(entry.size)}
                                </TableCell>
                              )}
                              {!isMobile && !entry.isDirectory && (
                                <TableCell className="px-3 py-2 text-muted-foreground sm:px-4">
                                  {metadataContent}
                                </TableCell>
                              )}
                              {!isMobile && (
                                <TableCell className="px-3 py-2 text-muted-foreground sm:px-4">{formatDate(entry.modifiedAt)}</TableCell>
                              )}
                            </TableRow>
                          );
                          return (
                            <FileActionsMenu
                              key={entry.path}
                              entry={entry}
                              accountID={state.activeAccountId}
                              refreshingMetadata={refreshingMetadata}
                              refreshingCover={refreshingCover}
                              onRefreshMetadata={isVideo(entry) ? () => void refreshVideoMetadata(entry) : undefined}
                              onRefreshCover={isVideo(entry) ? () => void refreshVideoCover(entry) : undefined}
                              onAction={(kind) => setFileAction({ kind, entry, accountID: state.activeAccountId })}
                              onOpenChange={(open) => {
                                if (open) {
                                  openContextMenuPath.current = entry.path;
                                }
                              }}
                              onCloseComplete={() => {
                                if (openContextMenuPath.current === entry.path) {
                                  openContextMenuPath.current = "";
                                }
                              }}
                            >
                              {row}
                            </FileActionsMenu>
                          );
                        })}
                    </TableBody>
                  </Table>
                </ScrollArea>
                </VideoCoverPreview>
                {visibleEntries.length === 0 && !preparingCachedDirectory && (
                  <div className={cn(
                    "absolute inset-x-0 bottom-0 flex items-center justify-center text-muted-foreground",
                    isMobile ? "top-0" : "top-10",
                  )}>
                    {loading
                      ? <LoaderCircle role="status" aria-label="正在加载目录" className="size-5 animate-spin" />
                      : "当前目录为空"}
                  </div>
                )}
              </div>
        </div>
      </main>

      {fileAction && <FileActionDialog
        ref={fileActionDialogRef}
        action={fileAction}
        isMobile={isMobile}
        titleLines={state.titleLines}
        initialEntries={fileAction.kind === "move" ? getCachedDirectory(parentDirectory(fileAction.entry.path)) ?? undefined : undefined}
        browseDirectory={browseMoveDirectory}
        properties={fileAction.kind === "properties" ? getFileProperties(fileAction.entry, accounts.find((account) => account.id === fileAction.accountID)?.name ?? "", isVideo(fileAction.entry), videoMetadataByPath[fileAction.entry.path]) : undefined}
        onClosed={() => setFileAction(null)}
        onComplete={completeFileAction}
      />}

      <Dialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        onOpenChangeComplete={(open) => {
          if (!open) setAccountPendingDelete(null);
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>删除 {accountPendingDelete?.name}？</DialogTitle>
            <DialogDescription>将删除这个 WebDAV 配置和本次浏览状态。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>
              取消
            </Button>
            <Button
              onClick={() => {
                const account = accountPendingDelete;
                setDeleteDialogOpen(false);
                if (account) void removeWebDAVAccount(account);
              }}
            >
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={showSettings}
        onOpenChange={(open) => {
          if (!open) closeSettings();
        }}
      >
        <DialogContent
          fullscreen="small-screen"
          className="flex h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden p-0 sm:h-[90vh] sm:w-[92vw] sm:max-w-4xl"
        >
          <DialogHeader className="shrink-0 border-b px-4 py-3 sm:px-6">
            <DialogTitle className="pr-8">设置</DialogTitle>
          </DialogHeader>
          <Tabs value={settingsTab} onValueChange={(value) => setSettingsTab(value as SettingsTab)} className="min-h-0 flex-1 gap-0 overflow-hidden">
            <div className="w-full shrink-0 px-3 pt-3 sm:px-6 sm:pt-4">
              <TabsList className="grid w-full grid-cols-4">
                <TabsTrigger value="accounts">网盘</TabsTrigger>
                <TabsTrigger value="display">显示</TabsTrigger>
                <TabsTrigger value="playback">播放</TabsTrigger>
                <TabsTrigger value="storage">存储</TabsTrigger>
              </TabsList>
            </div>
            <SettingsTabPanel value="accounts">
              <Card>
                <CardHeader>
                  <div className="flex items-center justify-between gap-3 sm:gap-4">
                    <div className="space-y-1.5">
                      <CardTitle>WebDAV 网盘</CardTitle>
                    </div>
                    <Button size="sm" className="shrink-0 whitespace-nowrap" onClick={() => {
                        setEditingAccount(null);
                        setAccountDialogOpen(true);
                    }}>
                      <Plus data-icon="inline-start" />
                      添加账户
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="divide-y rounded-lg border">
                    {accounts.map((account) => (
                      <div key={account.id} className="flex items-center justify-between gap-3 p-3 sm:p-4">
                        <div className="flex min-w-0 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <TruncatedName name={account.name} className="font-medium" />
                            {account.id === state.activeAccountId && <Badge variant="secondary">当前</Badge>}
                          </div>
                          <div className="truncate text-xs text-muted-foreground" title={account.endpoint}>{account.endpoint}</div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => void testWebDAVAccount(account)}
                            disabled={testingAccountIDs.has(account.id)}
                            aria-busy={testingAccountIDs.has(account.id)}
                            aria-label="测试连接"
                            title="测试连接"
                          >
                            {testingAccountIDs.has(account.id) ? <Spinner aria-label="正在测试连接" /> : <Activity />}
                          </Button>
                          <AccountActionsMenu onEdit={() => {
                              setEditingAccount(account);
                              setAccountDialogOpen(true);
                            }} onDelete={() => {
                              setAccountPendingDelete(account);
                              setDeleteDialogOpen(true);
                            }} />
                        </div>
                      </div>
                    ))}
                    {accounts.length === 0 && <Empty><EmptyDescription>暂无账户</EmptyDescription></Empty>}
                  </div>
                </CardContent>
              </Card>

            </SettingsTabPanel>
            <SettingsTabPanel value="display">
              <TitleLinesSettings value={state.titleLines} previewWidth={state.coverPreviewWidth} isMobile={isMobile} onSave={setState} />
            </SettingsTabPanel>

            <SettingsTabPanel value="playback">
              <Card>
                <CardHeader>
                  <CardTitle>播放</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex w-full items-center">
                    <Label htmlFor="default-muted" className="flex-1 cursor-pointer self-stretch pr-4">默认静音</Label>
                    <Switch
                      id="default-muted"
                      checked={state.defaultMuted}
                      disabled={defaultMutedSaving}
                      onCheckedChange={(checked) => void saveDefaultMuted(checked)}
                    />
                  </div>
                  <div className="flex w-full items-center">
                    <Label htmlFor="progress-time-display" className="flex-1 cursor-pointer self-stretch pr-4">进度条显示剩余时间</Label>
                    <Switch
                      id="progress-time-display"
                      checked={state.showRemainingTime}
                      disabled={remainingTimeSaving}
                      onCheckedChange={(checked) => void saveShowRemainingTime(checked)}
                    />
                  </div>
                  <Separator />
                  <div className="grid max-w-xs gap-2">
                    <Label htmlFor="mobile-long-press-rate">长按倍速</Label>
                    <Input
                      id="mobile-long-press-rate"
                      type="number"
                      min={1}
                      max={8}
                      step={0.25}
                      value={mobileLongPressRateInput}
                      onChange={(event) => setMobileLongPressRateInput(event.target.value)}
                    />
                  </div>
                  <Button
                    onClick={() => void saveMobileLongPressRate()}
                    disabled={!mobileLongPressRateChanged}
                  >
                    保存
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>全屏信息</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex w-full items-center">
                    <Label htmlFor="fullscreen-hud-enabled" className="flex-1 cursor-pointer self-stretch pr-4">显示顶部信息</Label>
                    <Switch
                      id="fullscreen-hud-enabled"
                      checked={fullscreenHUDEnabledInput}
                      className="data-disabled:cursor-pointer"
                      disabled={fullscreenHUDToggleSaving}
                      onCheckedChange={(checked) => void setFullscreenHUDEnabled(checked)}
                    />
                  </div>
                  <Separator />
                  <div className="grid max-w-xs gap-2">
                    <Label htmlFor="fullscreen-hud-side-offset">左右偏移（px）</Label>
                    <Input
                      id="fullscreen-hud-side-offset"
                      type="number"
                      min={0}
                      max={200}
                      value={fullscreenHUDSideOffsetInput}
                      onChange={(event) => setFullscreenHUDSideOffsetInput(event.target.value)}
                    />
                  </div>
                  <Button
                    onClick={() => void saveFullscreenHUDSettings()}
                    disabled={!fullscreenHUDSettingsChanged}
                  >
                    保存
                  </Button>
                </CardContent>
              </Card>

            </SettingsTabPanel>
            <SettingsTabPanel value="storage">
              <Card>
                <CardHeader>
                  <CardTitle>浏览缓存</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor="directory-cache-max-size">每个网盘大小上限（MB）</Label>
                      <Input
                        id="directory-cache-max-size"
                        type="number"
                        min={1}
                        max={1024}
                        value={directoryCacheMaxSizeInput}
                        onChange={(event) => setDirectoryCacheMaxSizeInput(event.target.value)}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="directory-cache-ttl">文件列表缓存时间（分钟）</Label>
                      <Input
                        id="directory-cache-ttl"
                        type="number"
                        min={1}
                        max={1440}
                        value={directoryCacheTTLInput}
                        onChange={(event) => setDirectoryCacheTTLInput(event.target.value)}
                      />
                    </div>
                  </div>
                  <Button
                    onClick={() => void saveDirectoryCacheSettings()}
                    disabled={!directoryCacheSettingsChanged}
                  >
                    保存
                  </Button>
                  <Separator />
                  <div className="space-y-2">
                    <div className="text-sm font-medium">文件列表缓存</div>
                    <div className="divide-y rounded-lg border">
                      {accounts.map((account) => {
                        const stats = providerBrowseStats[account.id]?.directoryCache;
                        return (
                          <div key={account.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 p-3 sm:p-4">
                            <TruncatedName name={account.name} className="min-w-20 flex-1 font-medium" />
                            <div className="flex shrink-0 items-center gap-2">
                              <Badge variant="outline">
                                {stats?.totalBytes ? formatSize(stats.totalBytes) : "0 B"} / {directoryCacheSettings.maxSizeMB} MB
                              </Badge>
                              <Button variant="outline" size="sm" onClick={() => clearDirectoryCache(account.id)} disabled={!stats?.count} aria-label={`清空 ${account.name} 的文件列表缓存`}>
                                <Trash2 />
                                清空
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                      {accounts.length === 0 && <Empty><EmptyDescription>暂无账户</EmptyDescription></Empty>}
                    </div>
                  </div>
                  <Separator />
                  <div className="flex flex-wrap gap-2 text-sm">
                    <Badge variant="outline">
                      滚动位置：每个网盘最多 {DIRECTORY_SCROLL_POSITION_CACHE_LIMIT} 个目录
                    </Badge>
                    <Badge variant="outline">
                      后退 / 前进：每个方向每个网盘最多 {DIRECTORY_HISTORY_LIMIT} 条
                    </Badge>
                  </div>
                </CardContent>
              </Card>

              <VideoDataCacheSettings maxSizeMB={state.videoDataMaxSizeMB} onSave={syncBackendState} />

              <Card>
                <CardHeader>
                  <CardTitle>视频元信息缓存</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor="video-metadata-max-size">总大小上限（MB）</Label>
                      <Input
                        id="video-metadata-max-size"
                        type="number"
                        min={16}
                        max={10240}
                        value={videoMetadataMaxSizeInput}
                        onChange={(event) => setVideoMetadataMaxSizeInput(event.target.value)}
                      />
                    </div>

                  </div>
                  <Button
                    onClick={() => void saveVideoMetadataSettings()}
                    disabled={!videoMetadataSettingsChanged}
                  >
                    保存
                  </Button>
                  <Separator />
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span>空间占用</span>
                      <Badge variant="outline">
                        {videoMetadataStats.totalBytes === 0 ? "0 B" : formatSize(videoMetadataStats.totalBytes)} / {state.videoMetadataMaxSizeMB} MB
                      </Badge>
                      <Badge variant="outline">{videoMetadataStats.count} 项</Badge>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void clearVideoMetadataCache()}
                      disabled={videoMetadataStats.count === 0}
                    >
                      <Trash2 />
                      清空
                    </Button>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>视频封面缓存</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor="video-cover-max-size">总大小上限（MB）</Label>
                      <Input id="video-cover-max-size" type="number" min={1} max={10240} value={videoCoverMaxSizeInput} onChange={(event) => setVideoCoverMaxSizeInput(event.target.value)} />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="video-metadata-thumbnail-offset">封面截帧位置（%）</Label>
                      <Input id="video-metadata-thumbnail-offset" type="number" min={0} max={100} value={videoMetadataThumbnailOffsetPercentInput} onChange={(event) => setVideoMetadataThumbnailOffsetPercentInput(event.target.value)} />
                    </div>
                  </div>
                  <Button onClick={() => void saveVideoCoverSettings()} disabled={!videoCoverSettingsChanged}>保存</Button>
                  <Separator />
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span>空间占用</span>
                      <Badge variant="outline">
                        {videoSnapshotStats.coverBytes === 0 ? "0 B" : formatSize(videoSnapshotStats.coverBytes)} / {state.videoCoverMaxSizeMB} MB
                      </Badge>
                      <Badge variant="outline">{videoSnapshotStats.coverCount} 张</Badge>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => void clearVideoCoverCache()} disabled={videoSnapshotStats.coverCount === 0}>
                      <Trash2 />
                      清空
                    </Button>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>关键帧截图缓存</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor="video-snapshot-max-size">总大小上限（MB）</Label>
                      <Input id="video-snapshot-max-size" type="number" min={64} max={10240} value={videoSnapshotMaxSizeInput} onChange={(event) => setVideoSnapshotMaxSizeInput(event.target.value)} />
                    </div>
                  </div>
                  <Button onClick={() => void saveVideoSnapshotSettings()} disabled={!videoSnapshotSettingsChanged}>保存</Button>
                  <Separator />
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span>空间占用</span>
                      <Badge variant="outline">
                        {videoSnapshotStats.snapshotBytes === 0 ? "0 B" : formatSize(videoSnapshotStats.snapshotBytes)} / {state.videoSnapshotMaxSizeMB} MB
                      </Badge>
                      <Badge variant="outline">{videoSnapshotStats.snapshotCount} 张</Badge>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => void clearVideoKeyframeCache()} disabled={videoSnapshotStats.snapshotCount === 0}>
                      <Trash2 />
                      清空
                    </Button>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>播放进度</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor="playback-max-size">总大小上限（MB）</Label>
                      <Input
                        id="playback-max-size"
                        type="number"
                        min={1}
                        max={1024}
                        value={playbackMaxSizeInput}
                        onChange={(event) => setPlaybackMaxSizeInput(event.target.value)}
                      />
                    </div>
                  </div>
                  <Button
                    onClick={() => void savePlaybackProgressSettings()}
                    disabled={!playbackProgressSettingsChanged}
                  >
                    保存
                  </Button>
                  <Separator />
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span>空间占用</span>
                      <Badge variant="outline">
                        {playbackProgressStats.totalBytes === 0 ? "0 B" : formatSize(playbackProgressStats.totalBytes)} / {state.playbackMaxSizeMB} MB
                      </Badge>
                      <Badge variant="outline">{playbackProgressStats.count} 个视频</Badge>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void clearPlaybackProgress()}
                      disabled={playbackProgressStats.count === 0}
                    >
                      <Trash2 />
                      清空
                    </Button>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:gap-4">
                    <CardTitle>本地存储</CardTitle>
                    {!isMobile && (
                      <Button variant="outline" size="sm" onClick={() => void openStorageDirectory()}>
                        <FolderOpen />
                        打开目录
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="grid gap-4 text-sm">
                  <div className="grid gap-1">
                    <span className="text-muted-foreground">数据目录</span>
                    <code className="break-all rounded bg-muted px-2 py-1">{state.storageDirectory}</code>
                  </div>
                </CardContent>
              </Card>
            </SettingsTabPanel>
          </Tabs>
        </DialogContent>
      </Dialog>

      {accountDialogOpen && (
        <WebDAVAccountDialog
          account={editingAccount}
          onClose={() => setAccountDialogOpen(false)}
          onSave={saveWebDAVAccount}
        />
      )}

      <Dialog
        open={videoDialogOpen}
        onOpenChange={(open) => {
          if (!open) closeVideo();
        }}
        onOpenChangeComplete={(open) => {
          if (open) return;
          const shouldResumeMetadata = activeVideo !== null;
          setActiveVideo(null);
          if (shouldResumeMetadata && !loading && entries.length > 0) {
            startThumbnailLoading(entries, directoryRequestId.current);
          }
        }}
      >
        <DialogContent
          fullscreen={isAndroid ? true : "small-screen"}
          className={isAndroid
            ? "flex h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
            : "flex h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden p-0 sm:h-[90vh] sm:w-[95vw] sm:max-w-[95vw]"}
        >
          <DialogHeader className="border-b px-3 py-3 sm:px-5 sm:py-4">
            <DialogTitle className="truncate pr-8">
              <span title={activeVideo?.path}>{activeVideo?.name ?? "视频播放"}</span>
            </DialogTitle>
          </DialogHeader>
          <div className="min-h-0 flex-1 bg-black">
            {activeVideo && (
              <VideoPlayer
                src={activeVideo.url}
                fileSize={activeVideo.size}
                remotePath={activeVideo.path}
                modifiedAt={activeVideo.modifiedAt}
                initialPosition={activeVideo.resumePosition}
                isAndroid={isAndroid}
                isMobile={isMobile}
                mobileLongPressRate={state.mobileLongPressRate}
                defaultMuted={state.defaultMuted}
                showRemainingTime={state.showRemainingTime}
                titleLines={state.titleLines}
                fullscreenHUDEnabled={state.fullscreenHudEnabled}
                fullscreenHUDSideOffsetPX={state.fullscreenHudSideOffsetPx}
                directoryVideos={directoryVideos}
                onSelectVideo={activateVideoEntry}
                onPersistProgress={persistPlaybackProgress}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
      <Toaster />
    </div>
  );
}

export default App;
