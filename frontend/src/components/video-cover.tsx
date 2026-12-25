import { useEffect, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import { Play } from "lucide-react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Spinner } from "@/components/ui/spinner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type CoverPreview = { src: string; name: string };

export type VideoCoverPreviewHandle = { close: () => boolean };

function isCoverPreviewTarget(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest("[data-cover-preview-trigger], [data-cover-preview-popup]"));
}

function MobileCoverPreview({ children, closeRef }: { children: ReactNode; closeRef?: Ref<VideoCoverPreviewHandle> }) {
  const openRef = useRef(false);
  const actionsRef = useRef<{ close: () => void; unmount: () => void }>(null);
  // Android 返回键先关闭当前预览，关闭后才交给目录导航。
  useImperativeHandle(closeRef, () => ({
    close() {
      if (!openRef.current || !actionsRef.current) return false;
      actionsRef.current.close();
      return true;
    },
  }), []);
  useEffect(() => {
    // 触屏的 outside-press 可能先于 click 关闭 Popover，记录当前手势是否始于外部。
    let outsidePress = false;
    const isPreviewVisible = () => openRef.current || document.querySelector("[data-cover-preview-popup]") !== null;
    const onPointerDown = (event: PointerEvent) => {
      outsidePress = isPreviewVisible() && !isCoverPreviewTarget(event.target);
    };
    const onPointerCancel = () => { outsidePress = false; };
    const onClick = (event: MouseEvent) => {
      const shouldDismiss = !isCoverPreviewTarget(event.target) &&
        ((event.detail !== 0 && outsidePress) || isPreviewVisible());
      outsidePress = false;
      if (!shouldDismiss) return;
      event.preventDefault();
      event.stopPropagation();
      if (openRef.current) actionsRef.current?.close();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("click", onClick, true);
    };
  }, []);

  return <Popover<CoverPreview> actionsRef={actionsRef} onOpenChange={(open) => { openRef.current = open; }}>
    {({ payload }) => <>
      {children}
      {payload && <PopoverContent data-cover-preview-popup="" side="right" align="start" sideOffset={8} collisionAvoidance={{ side: "none", align: "shift", fallbackAxisSide: "none" }} aria-label={`${payload.name} 封面预览`} className="w-dvw max-w-(--available-width) p-1" onClick={(event) => event.stopPropagation()}>
        <img src={payload.src} alt={`${payload.name} 封面预览`} className="max-h-[min(70dvh,calc(var(--available-height)-0.5rem))] w-full rounded-md object-contain" />
      </PopoverContent>}
    </>}
  </Popover>;
}

export function VideoCoverPreview({ children, width, isMobile, closeRef }: { children: ReactNode; width: number; isMobile: boolean; closeRef?: Ref<VideoCoverPreviewHandle> }) {
  if (isMobile) return <MobileCoverPreview closeRef={closeRef}>{children}</MobileCoverPreview>;
  if (!width) return children;
  return <HoverCard<CoverPreview>>
    {({ payload }) => <>
      {children}
      {payload && <HoverCardContent side="right" align="start" sideOffset={8} className="w-auto max-w-(--available-width) animate-none! p-1" style={{ width }} onClick={(event) => event.stopPropagation()}>
        <img src={payload.src} alt={`${payload.name} 封面预览`} className="max-h-[min(70dvh,var(--available-height))] w-full rounded-md object-contain" />
      </HoverCardContent>}
    </>}
  </HoverCard>;
}

export function VideoCover({ src, name, refreshing, previewWidth, isMobile, canPreview }: {
  src?: string; name: string; refreshing: boolean; previewWidth: number; isMobile: boolean;
  canPreview: () => boolean;
}) {
  const coverClass = "relative flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted sm:h-14 sm:w-24";
  const content = <>
    {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : <Play className="size-4" />}
    {refreshing && <span className="absolute inset-0 flex items-center justify-center bg-background/60"><Spinner aria-label="正在刷新封面" className="size-5" /></span>}
  </>;
  if (src && isMobile) {
    return <PopoverTrigger<CoverPreview> data-cover-preview-trigger="" className={coverClass} aria-label={`预览 ${name} 的封面`} payload={{ src, name }} onClick={(event) => {
      event.stopPropagation();
      if (!canPreview()) event.preventBaseUIHandler();
    }}>{content}</PopoverTrigger>;
  }
  const cover = <span className={coverClass}>{content}</span>;
  if (!src || !previewWidth) return cover;
  return <HoverCardTrigger<CoverPreview> render={cover} payload={{ src, name }} delay={0} closeDelay={150} />;
}
