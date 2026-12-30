'use client';

import '../styles/base.css';
import '../styles/audio/theme.css';
import '../styles/video/captions.css';
import '../styles/video/theme.css';
import '../styles/popups.css';
import '../styles/sliders.css';
import type { SliderPreviewOverflow } from '@videojs/core';
import { Slider as SliderPrimitive, TimeSlider as TimeSliderPrimitive, usePlayer } from '@videojs/react';
import { selectBuffer, selectTime } from '@videojs/core/dom';
import { SpinnerIcon as SpinnerIconPrimitive } from '@videojs/react/icons';
import { useEffect, type CSSProperties } from 'react';
import { getTimeSliderBufferRanges, getTimeSliderFillOverride } from '@/lib/time-slider-progress';

import { SliderFill, SliderThumb, SliderTrack } from '@/components/videojs/ui/slider';
import { cn, resolveClassName } from '@/lib/resolve-class-name';

export interface TimeSliderProps extends Omit<TimeSliderPrimitive.RootProps, 'children' | 'onProgress'> {
  previewOverflow?: SliderPreviewOverflow | undefined;
  showPreview?: boolean;
  /** Draws the thumbnail preview image in place of the one the skin renders. */
  renderThumbnail?: SliderPrimitive.Thumbnail.ImageProps['render'];
  onProgress?: (progress: { position: number; duration: number; dragging: boolean }) => void;
}

function ProgressSync({ position, duration, dragging, onProgress }: { position: number; duration: number; dragging: boolean; onProgress?: TimeSliderProps['onProgress'] }) {
  useEffect(() => { onProgress?.({ position, duration, dragging }); }, [position, duration, dragging, onProgress]);
  return null;
}

export function TimeSlider({
  className,
  previewOverflow = 'visible',
  showPreview = true,
  renderThumbnail,
  onProgress,
  ...props
}: TimeSliderProps = {}) {
  // Video.js 的 buffer feature 已按 progress 等媒体事件同步真实 TimeRanges。
  const buffered = usePlayer(state => selectBuffer(state)?.buffered);
  const duration = usePlayer(state => selectTime(state)?.duration ?? 0);
  return (
    <TimeSliderPrimitive.Root
      className={(state) => cn('media-slider', 'media-time-slider', resolveClassName(className, state))}
      {...props}
      pauseOnDrag={false}
      render={(props, state) => {
        const fill = getTimeSliderFillOverride(state, (props.style as CSSProperties & { '--media-slider-fill'?: string | number })?.['--media-slider-fill']);
        const style = fill === undefined ? props.style : { ...props.style, '--media-slider-fill': fill } as CSSProperties;
        return <div {...props} style={style}>
          <ProgressSync position={state.dragging ? state.duration * state.pointerPercent / 100 : state.currentTime} duration={state.duration} dragging={state.dragging} onProgress={onProgress} />
          {props.children}
        </div>;
      }}
    >
      <TimeSliderPrimitive.Chapters
        className={'media-time-slider-chapters'}
        renderChapter={(props, chapter) => (
          <div className={'media-time-slider-chapter'} {...props}>
            <TimeSliderPrimitive.Track render={<SliderTrack />} className={'media-time-slider-chapter-track'}>
              {getTimeSliderBufferRanges(buffered ?? [], duration, chapter.start, chapter.end).map((range, index) => (
                <div key={index} aria-hidden="true" className="media-time-slider-buffer-range" style={{
                  '--media-buffer-range-start': range.start + '%',
                  '--media-buffer-range-end': range.end + '%',
                } as CSSProperties} />
              ))}
              <TimeSliderPrimitive.Fill render={<SliderFill />} className={'media-time-slider-chapter-layer'} />
            </TimeSliderPrimitive.Track>
          </div>
        )}
      ></TimeSliderPrimitive.Chapters>
      <TimeSliderPrimitive.Thumb render={<SliderThumb />} className={'media-time-slider-thumb'} />
      {showPreview && (
        <TimeSliderPrimitive.Preview className={'media-slider-preview'} overflow={previewOverflow}>
          <SliderPrimitive.Thumbnail.Root
            className={cn('media-slider-preview-content', 'media-popup-surface', 'media-slider-thumbnail')}
          >
            <SliderPrimitive.Thumbnail.Image render={renderThumbnail} className={'media-slider-thumbnail-image'} />

            <SpinnerIconPrimitive className={'media-slider-thumbnail-spinner-icon'} />
          </SliderPrimitive.Thumbnail.Root>
          <div className={cn('media-slider-preview-content', 'media-time-slider-preview-content')}>
            <TimeSliderPrimitive.ChapterTitle className={'media-time-slider-chapter-title'} />
            <TimeSliderPrimitive.Value className={'media-time-slider-value'} type="pointer" />
          </div>
        </TimeSliderPrimitive.Preview>
      )}
    </TimeSliderPrimitive.Root>
  );
}
