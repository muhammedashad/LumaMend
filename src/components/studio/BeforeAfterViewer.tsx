import * as React from 'react';
import {
  Columns2,
  Crosshair,
  Eye,
  Maximize2,
  SlidersHorizontal,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { WatermarkRegion } from '@/engine/types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type ComparisonMode = 'slider' | 'side-by-side';

export interface BrushStrokePoint {
  x: number;
  y: number;
  radius: number;
  mode: 'add' | 'erase';
}

interface BeforeAfterViewerProps {
  beforeUrl: string;
  afterUrl: string | null;
  width: number;
  height: number;
  roi?: WatermarkRegion;
  beforeLabel?: string;
  afterLabel?: string;
  maskOverlayUrl?: string | null;
  showMaskOverlay?: boolean;
  brushMode?: 'off' | 'add' | 'erase';
  brushRadius?: number;
  onBrushStroke?: (points: BrushStrokePoint[]) => void;
}

export function BeforeAfterViewer({
  beforeUrl,
  afterUrl,
  width,
  height,
  roi,
  beforeLabel = 'Original (Watermarked)',
  afterLabel = 'Cleaned Preview',
  maskOverlayUrl = null,
  showMaskOverlay = false,
  brushMode = 'off',
  brushRadius = 14,
  onBrushStroke,
}: BeforeAfterViewerProps) {
  const [mode, setMode] = React.useState<ComparisonMode>('slider');
  const [sliderPos, setSliderPos] = React.useState(15);
  const [zoom, setZoom] = React.useState<'fit' | 1 | 2 | 4>('fit');
  const [showRoiBox, setShowRoiBox] = React.useState(false);
  const [isDragging, setIsDragging] = React.useState(false);

  const stageRef = React.useRef<HTMLDivElement>(null);
  const scrollWrapRef = React.useRef<HTMLDivElement>(null);
  const brushCanvasRef = React.useRef<HTMLCanvasElement>(null);
  const paintingRef = React.useRef(false);
  const strokePointsRef = React.useRef<BrushStrokePoint[]>([]);

  const isBrushingActive = brushMode !== 'off' && Boolean(onBrushStroke);

  const mapPointerToNative = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(width - 1, ((clientX - rect.left) / rect.width) * width));
    const y = Math.max(0, Math.min(height - 1, ((clientY - rect.top) / rect.height) * height));
    return { x, y };
  };

  const drawLiveStroke = (pts: BrushStrokePoint[]) => {
    const canvas = brushCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const pt of pts) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.radius, 0, Math.PI * 2);
      ctx.fillStyle = pt.mode === 'add' ? 'rgba(34, 197, 94, 0.55)' : 'rgba(244, 63, 94, 0.55)';
      ctx.fill();
    }
  };

  const commitBrushStroke = () => {
    if (!paintingRef.current) return;
    paintingRef.current = false;
    const pts = strokePointsRef.current;
    strokePointsRef.current = [];
    drawLiveStroke([]);
    if (pts.length > 0 && onBrushStroke) {
      onBrushStroke(pts);
    }
  };

  const updateSliderFromClientX = React.useCallback((clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSliderPos(Math.max(0, Math.min(100, pct)));
  }, []);

  React.useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: PointerEvent) => updateSliderFromClientX(e.clientX);
    const onUp = () => setIsDragging(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [isDragging, updateSliderFromClientX]);

  const focusOnWatermarkCorner = () => {
    setZoom(2);
    requestAnimationFrame(() => {
      const wrap = scrollWrapRef.current;
      if (!wrap || !roi) return;
      const targetX = (roi.x + roi.width * 0.5) * 2 - wrap.clientWidth * 0.5;
      const targetY = (roi.y + roi.height * 0.5) * 2 - wrap.clientHeight * 0.5;
      wrap.scrollTo({
        left: Math.max(0, targetX),
        top: Math.max(0, targetY),
        behavior: 'smooth',
      });
    });
  };

  const hasAfter = Boolean(afterUrl);
  const zoomedWidth = zoom === 'fit' ? undefined : Math.round(width * zoom);
  const zoomedHeight = zoom === 'fit' ? undefined : Math.round(height * zoom);

  return (
    <div className="flex flex-col rounded-2xl border border-[#292938] bg-[#12121A] overflow-hidden">
      {/* Inspection Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292938] bg-[#14141e] px-4 py-2.5">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={mode === 'slider' ? 'secondary' : 'ghost'}
            onClick={() => setMode('slider')}
            className="min-h-[44px] sm:min-h-0 sm:h-8 text-xs"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#8B5CF6]" />
            Split Slider
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === 'side-by-side' ? 'secondary' : 'ghost'}
            onClick={() => setMode('side-by-side')}
            className="min-h-[44px] sm:min-h-0 sm:h-8 text-xs"
          >
            <Columns2 className="h-3.5 w-3.5 text-[#6D7CFF]" />
            Side-by-Side
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {roi && (
            <>
              <Button
                type="button"
                size="sm"
                variant={showRoiBox ? 'secondary' : 'ghost'}
                onClick={() => setShowRoiBox((v) => !v)}
                className="min-h-[44px] sm:min-h-0 sm:h-8 text-xs"
              >
                <Eye className="h-3.5 w-3.5" />
                ROI Box
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={focusOnWatermarkCorner}
                className="min-h-[44px] sm:min-h-0 sm:h-8 text-xs"
              >
                <Crosshair className="h-3.5 w-3.5 text-[#8B5CF6]" />
                Inspect Corner (200%)
              </Button>
            </>
          )}

          <div className="ml-1 flex items-center rounded-lg border border-[#292938] bg-[#0e0e15] p-0.5">
            {(['fit', 1, 2, 4] as const).map((level) => (
              <button
                key={String(level)}
                type="button"
                onClick={() => setZoom(level)}
                className={cn(
                  'min-h-[44px] sm:min-h-0 rounded-md px-2.5 sm:px-2 py-1 text-[11px] font-mono transition-colors cursor-pointer',
                  zoom === level
                    ? 'bg-[#191924] text-[#F8F8FC]'
                    : 'text-[#9999AA] hover:text-[#F8F8FC]'
                )}
              >
                {level === 'fit' ? 'Fit' : `${level * 100}%`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Viewport */}
      <div
        ref={scrollWrapRef}
        className="checkerboard-bg relative max-h-[540px] min-h-[300px] w-full overflow-auto p-4 flex"
      >
        {mode === 'slider' || !hasAfter || isBrushingActive ? (
          <div
            ref={stageRef}
            onPointerDown={(e) => {
              if (isBrushingActive && (brushMode === 'add' || brushMode === 'erase')) {
                e.currentTarget.setPointerCapture(e.pointerId);
                paintingRef.current = true;
                const pt = mapPointerToNative(e.clientX, e.clientY);
                if (pt) {
                  strokePointsRef.current = [{ x: pt.x, y: pt.y, radius: brushRadius, mode: brushMode }];
                  drawLiveStroke(strokePointsRef.current);
                }
                return;
              }
              if (!hasAfter) return;
              setIsDragging(true);
              updateSliderFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (!paintingRef.current || !isBrushingActive || (brushMode !== 'add' && brushMode !== 'erase')) return;
              const pt = mapPointerToNative(e.clientX, e.clientY);
              if (pt) {
                strokePointsRef.current.push({ x: pt.x, y: pt.y, radius: brushRadius, mode: brushMode });
                drawLiveStroke(strokePointsRef.current);
              }
            }}
            onPointerUp={() => commitBrushStroke()}
            onPointerCancel={() => commitBrushStroke()}
            className={cn(
              'm-auto relative select-none overflow-hidden rounded-xl border border-[#292938] shadow-2xl',
              isBrushingActive ? 'cursor-crosshair' : hasAfter && 'cursor-ew-resize'
            )}
            style={
              zoom === 'fit'
                ? {
                    maxWidth: '100%',
                    aspectRatio: `${width} / ${height}`,
                    width:
                      width < height
                        ? `min(100%, ${Math.max(220, Math.round((500 * width) / Math.max(1, height)))}px)`
                        : 'min(100%, 820px)',
                  }
                : { width: `${zoomedWidth}px`, height: `${zoomedHeight}px`, flexShrink: 0 }
            }
          >
            {/* Base layer: Original */}
            <img
              src={beforeUrl}
              alt={beforeLabel}
              draggable={false}
              className="block h-full w-full object-contain pointer-events-none"
            />

            {/* Top layer: Cleaned clipped to right side of slider */}
            {afterUrl && !isBrushingActive && (
              <div
                className="absolute inset-0 overflow-hidden pointer-events-none"
                style={{ clipPath: `inset(0 0 0 ${sliderPos}%)` }}
              >
                <img
                  src={afterUrl}
                  alt={afterLabel}
                  draggable={false}
                  className="block h-full w-full object-contain"
                />
              </div>
            )}

            {/* 3-Layer Reconstruction Mask Overlay */}
            {showMaskOverlay && maskOverlayUrl && (
              <img
                src={maskOverlayUrl}
                alt="Watermark Reconstruction Mask Layers"
                draggable={false}
                className="pointer-events-none absolute inset-0 h-full w-full object-contain opacity-85"
              />
            )}

            {/* Interactive Manual Brush Preview Canvas */}
            {isBrushingActive && (
              <canvas
                ref={brushCanvasRef}
                width={width}
                height={height}
                className="pointer-events-none absolute inset-0 h-full w-full"
              />
            )}

            {/* ROI indicator */}
            {roi && showRoiBox && (
              <div
                className="pointer-events-none absolute border border-dashed border-[#8B5CF6] shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
                style={{
                  left: `${(roi.x / width) * 100}%`,
                  top: `${(roi.y / height) * 100}%`,
                  width: `${(roi.width / width) * 100}%`,
                  height: `${(roi.height / height) * 100}%`,
                }}
              >
                <span className="absolute -top-5 right-0 whitespace-nowrap rounded bg-[#09090D]/90 px-1.5 py-0.5 font-mono text-[10px] text-[#D8C7FF] border border-[#8B5CF6]/40">
                  {roi.x},{roi.y} · {roi.width}×{roi.height}
                </span>
              </div>
            )}

            {/* Slider divider handle */}
            {afterUrl && !isBrushingActive && (
              <div
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-gradient-to-b from-[#8B5CF6] via-[#F8F8FC] to-[#6D7CFF] shadow-[0_0_12px_rgba(139,92,246,0.9)]"
                style={{ left: `${sliderPos}%` }}
              >
                <div className="absolute left-1/2 top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[#8B5CF6] bg-[#09090D]/95 text-[#F8F8FC] shadow-lg">
                  <span className="font-mono text-[10px] font-semibold">⇄</span>
                </div>
              </div>
            )}

            {isBrushingActive && (
              <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-lg border border-emerald-400/40 bg-[#09090D]/90 px-3 py-1 text-[11px] font-medium text-emerald-200 backdrop-blur">
                Brush Active ({brushMode === 'add' ? 'Paint + Mask' : 'Erase - Mask'}) · Click &amp; drag directly on image
              </div>
            )}

            {/* Corner labels */}
            <div className="pointer-events-none absolute left-3 top-3 rounded-md border border-[#292938] bg-[#09090D]/80 px-2 py-1 text-[11px] font-medium text-[#F8F8FC] backdrop-blur">
              {beforeLabel}
            </div>
            {afterUrl && (
              <div className="pointer-events-none absolute right-3 top-3 rounded-md border border-[#8B5CF6]/40 bg-[#09090D]/80 px-2 py-1 text-[11px] font-medium text-[#D8C7FF] backdrop-blur">
                {afterLabel}
              </div>
            )}
          </div>
        ) : (
          <div className="grid w-full gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-[#9999AA]">
                <span>{beforeLabel}</span>
                <span className="font-mono">
                  {width} × {height}
                </span>
              </div>
              <div className="relative overflow-hidden rounded-xl border border-[#292938] bg-[#09090D]">
                <img
                  src={beforeUrl}
                  alt={beforeLabel}
                  style={
                    zoom === 'fit'
                      ? { width: '100%', height: 'auto' }
                      : { width: `${zoomedWidth}px`, height: `${zoomedHeight}px`, maxWidth: 'none' }
                  }
                  className="block"
                />
                {showMaskOverlay && maskOverlayUrl && (
                  <img
                    src={maskOverlayUrl}
                    alt="Watermark Mask Overlay"
                    draggable={false}
                    className="pointer-events-none absolute inset-0 h-full w-full object-contain opacity-85"
                  />
                )}
                {roi && showRoiBox && (
                  <div
                    className="pointer-events-none absolute border border-dashed border-amber-400/80"
                    style={{
                      left: `${(roi.x / width) * 100}%`,
                      top: `${(roi.y / height) * 100}%`,
                      width: `${(roi.width / width) * 100}%`,
                      height: `${(roi.height / height) * 100}%`,
                    }}
                  />
                )}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-[#D8C7FF]">
                <span>{afterLabel}</span>
                <span className="font-mono">
                  {width} × {height}
                </span>
              </div>
              <div className="relative overflow-hidden rounded-xl border border-[#8B5CF6]/40 bg-[#09090D]">
                <img
                  src={afterUrl || beforeUrl}
                  alt={afterLabel}
                  style={
                    zoom === 'fit'
                      ? { width: '100%', height: 'auto' }
                      : { width: `${zoomedWidth}px`, height: `${zoomedHeight}px`, maxWidth: 'none' }
                  }
                  className="block"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Footer status strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#292938] bg-[#101018] px-4 py-2 text-xs text-[#9999AA]">
        <span className="flex items-center gap-1.5">
          {zoom === 'fit' ? (
            <Maximize2 className="h-3.5 w-3.5" />
          ) : zoom > 1 ? (
            <ZoomIn className="h-3.5 w-3.5 text-[#8B5CF6]" />
          ) : (
            <ZoomOut className="h-3.5 w-3.5" />
          )}
          Resolution: <strong className="font-mono text-[#F8F8FC]">{width} × {height}</strong>
        </span>
        {mode === 'slider' && hasAfter && (
          <div className="flex items-center gap-2">
            <span>Split:</span>
            <input
              type="range"
              aria-label="Before and after split position"
              min={0}
              max={100}
              value={Math.round(sliderPos)}
              onChange={(e) => setSliderPos(Number(e.target.value))}
              className="h-1.5 w-28 accent-[#8B5CF6] cursor-pointer"
            />
            <span className="w-8 text-right font-mono text-[#F8F8FC]">
              {Math.round(sliderPos)}%
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
