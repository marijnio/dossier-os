import { useCallback, useEffect, useRef, useState } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { selectTranslations } from '../../engine/i18n';
import { useOsStore } from '../../store/useOsStore';

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4] as const;

interface ImageViewerProps {
  src: string;
  alt: string;
  caption?: string;
  variant: 'pane' | 'modal';
  onRequestExpand?: () => void;
}

/**
 * Responsive image viewer that scales images to fill the available container
 * in both the File Explorer preview pane and the expanded preview modal.
 */
export function ImageViewer({
  src,
  alt,
  caption,
  variant,
  onRequestExpand,
}: ImageViewerProps) {
  const t = useOsStore(selectTranslations);

  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const panStartRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [naturalSize, setNaturalSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [isPanning, setIsPanning] = useState(false);

  const stepZoom = useCallback((direction: 1 | -1) => {
    setZoom((current) => {
      if (direction > 0) {
        const next = ZOOM_STEPS.find((step) => step > current + 0.001);
        return next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      }
      const prev = [...ZOOM_STEPS].reverse().find((step) => step < current - 0.001);
      return prev ?? ZOOM_STEPS[0];
    });
  }, []);

  useEffect(() => {
    setZoom(1);
    setNaturalSize(null);
    setIsPanning(false);
    panStartRef.current = null;

    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
    }
  }, [src]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setStageSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height }
      );
    });

    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (variant !== 'modal') return;
    const stage = stageRef.current;
    if (!stage) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (e.deltaY < 0) {
        stepZoom(1);
      } else if (e.deltaY > 0) {
        stepZoom(-1);
      }
    };

    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [variant, stepZoom]);

  useEffect(() => {
    if (variant !== 'modal') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        stepZoom(1);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        stepZoom(-1);
      } else if (e.key === '0') {
        e.preventDefault();
        setZoom(1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [variant, stepZoom]);

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
    }
  };

  let renderedSize: { width: number; height: number } | null = null;
  if (
    stageSize.width > 0 &&
    stageSize.height > 0 &&
    naturalSize &&
    naturalSize.width > 0 &&
    naturalSize.height > 0
  ) {
    const availW = Math.max(1, stageSize.width - 2);
    const availH = Math.max(1, stageSize.height - 2);
    const fitScale = Math.min(availW / naturalSize.width, availH / naturalSize.height);
    const scale = variant === 'modal' ? fitScale * zoom : fitScale;
    renderedSize = {
      width: Math.max(1, Math.floor(naturalSize.width * scale)),
      height: Math.max(1, Math.floor(naturalSize.height * scale)),
    };
  }

  const imageStyle: React.CSSProperties | undefined = renderedSize
    ? { width: `${renderedSize.width}px`, height: `${renderedSize.height}px` }
    : undefined;

  const baseImgClass =
    'rounded border border-slate-300 bg-slate-900 object-contain shadow-sm select-none';
  const fallbackSizeClass = renderedSize ? '' : 'max-h-full max-w-full';

  if (variant === 'pane') {
    return (
      <div className="flex h-full min-h-0 w-full flex-col items-center gap-2">
        <div
          ref={stageRef}
          className="flex flex-1 min-h-0 w-full items-center justify-center overflow-hidden"
        >
          <img
            ref={imgRef}
            src={src}
            alt={alt}
            onLoad={handleImageLoad}
            onClick={onRequestExpand}
            title={onRequestExpand ? t.explorer.expandPreview : undefined}
            draggable={false}
            style={imageStyle}
            className={`${baseImgClass} ${fallbackSizeClass} ${
              onRequestExpand ? 'cursor-zoom-in' : ''
            }`}
          />
        </div>
        {caption && (
          <span className="shrink-0 max-w-full truncate font-mono text-[11px] text-slate-500">
            {caption}
          </span>
        )}
      </div>
    );
  }

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (zoom <= 1 || e.button !== 0) return;
    const stage = stageRef.current;
    if (!stage) return;

    stage.setPointerCapture(e.pointerId);
    panStartRef.current = {
      pointerId: e.pointerId,
      clientX: e.clientX,
      clientY: e.clientY,
      scrollLeft: stage.scrollLeft,
      scrollTop: stage.scrollTop,
    };
    setIsPanning(true);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = panStartRef.current;
    const stage = stageRef.current;
    if (!start || !stage || start.pointerId !== e.pointerId) return;

    const dx = e.clientX - start.clientX;
    const dy = e.clientY - start.clientY;
    stage.scrollLeft = start.scrollLeft - dx;
    stage.scrollTop = start.scrollTop - dy;
  };

  const handleStagePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = panStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;

    panStartRef.current = null;
    setIsPanning(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const minZoom = ZOOM_STEPS[0];
  const maxZoom = ZOOM_STEPS[ZOOM_STEPS.length - 1];

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <div
        ref={stageRef}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUpOrCancel}
        onPointerCancel={handleStagePointerUpOrCancel}
        className={`flex flex-1 min-h-0 w-full p-4 ${
          zoom > 1 ? 'overflow-auto' : 'overflow-hidden'
        } ${zoom > 1 ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : ''}`}
      >
        <div className="m-auto shrink-0">
          <img
            ref={imgRef}
            src={src}
            alt={alt}
            onLoad={handleImageLoad}
            onDoubleClick={() => setZoom((z) => (z === 1 ? 2 : 1))}
            draggable={false}
            style={imageStyle}
            className={`${baseImgClass} ${fallbackSizeClass}`}
          />
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-white px-4 py-2">
        <span className="min-w-0 truncate font-mono text-[11px] text-slate-500">
          {caption ?? ''}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => stepZoom(-1)}
            disabled={zoom <= minZoom}
            aria-label={t.explorer.zoomOut}
            title={t.explorer.zoomOut}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-300 bg-white text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            title={t.explorer.fitToWindow}
            className="inline-flex h-7 min-w-14 items-center justify-center rounded border border-slate-300 bg-white px-2 text-[11px] font-medium text-slate-700 transition hover:bg-slate-100 cursor-pointer"
          >
            {zoom === 1 ? t.explorer.fitLabel : `${Math.round(zoom * 100)}%`}
          </button>
          <button
            type="button"
            onClick={() => stepZoom(1)}
            disabled={zoom >= maxZoom}
            aria-label={t.explorer.zoomIn}
            title={t.explorer.zoomIn}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-300 bg-white text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
