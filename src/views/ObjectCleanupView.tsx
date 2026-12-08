import * as React from 'react';
import {
  Brush,
  CheckCircle2,
  Download,
  Eraser,
  Eye,
  EyeOff,
  Info,
  Loader2,
  RotateCcw,
  Sparkles,
  Square,
} from 'lucide-react';
import { cancelLamaInpaint } from '@/engine/lamaInpainter';
import { AI_MODEL_PROFILES } from '@/engine/modelLicenses';
import {
  decodeStudioImageFile,
  type DecodedStudioImage,
} from '@/engine/imageStudioEngine';
import { encodeEnhancedImage, rgbaToObjectUrl } from '@/engine/imageCodec';
import { runAiObjectCleanup } from '@/engine/aiLabEngine';
import { BeforeAfterViewer, type BrushStrokePoint } from '@/components/studio/BeforeAfterViewer';
import { Dropzone } from '@/components/studio/Dropzone';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Slider } from '@/components/ui/slider';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function ObjectCleanupView() {
  const [image, setImage] = React.useState<DecodedStudioImage | null>(null);
  const [maskBytes, setMaskBytes] = React.useState<Uint8Array | null>(null);
  const [maskOverlayUrl, setMaskOverlayUrl] = React.useState<string | null>(null);
  const [showMask, setShowMask] = React.useState(true);
  const [brushMode, setBrushMode] = React.useState<'off' | 'add' | 'erase'>('add');
  const [brushRadius, setBrushRadius] = React.useState(22);
  const [textureMatching, setTextureMatching] = React.useState(80);
  const [outFormat, setOutFormat] = React.useState<'image/png' | 'image/webp' | 'image/jpeg'>('image/png');

  const [afterUrl, setAfterUrl] = React.useState<string | null>(null);
  const [resultBlob, setResultBlob] = React.useState<Blob | null>(null);
  const [resultMeta, setResultMeta] = React.useState<{
    provider: string;
    timeMs: number;
    editedPixels: number;
  } | null>(null);
  const [isBusy, setIsBusy] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  React.useEffect(() => {
    return () => {
      if (image?.originalUrl) URL.revokeObjectURL(image.originalUrl);
      if (maskOverlayUrl) URL.revokeObjectURL(maskOverlayUrl);
      if (afterUrl) URL.revokeObjectURL(afterUrl);
    };
  }, [image?.originalUrl, maskOverlayUrl, afterUrl]);

  const rebuildMaskOverlay = async (mask: Uint8Array, w: number, h: number) => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      if (mask[i] > 0) {
        const p = i * 4;
        rgba[p] = 139;
        rgba[p + 1] = 92;
        rgba[p + 2] = 246;
        rgba[p + 3] = 175;
      }
    }
    const nextUrl = await rgbaToObjectUrl(rgba, w, h);
    setMaskOverlayUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
  };

  const handleFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    if (image?.originalUrl) URL.revokeObjectURL(image.originalUrl);
    if (afterUrl) URL.revokeObjectURL(afterUrl);
    setAfterUrl(null);
    setResultBlob(null);
    setResultMeta(null);

    try {
      const dec = await decodeStudioImageFile(f);
      setImage(dec);
      const freshMask = new Uint8Array(dec.width * dec.height);
      setMaskBytes(freshMask);
      setBrushMode('add');
      await rebuildMaskOverlay(freshMask, dec.width, dec.height);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to decode image.');
    }
  };

  const handleBrushStroke = (points: BrushStrokePoint[]) => {
    if (!image || !maskBytes) return;
    const next = new Uint8Array(maskBytes);
    const w = image.width;
    const h = image.height;
    for (const pt of points) {
      const r2 = pt.radius * pt.radius;
      const x0 = Math.max(0, Math.floor(pt.x - pt.radius));
      const x1 = Math.min(w - 1, Math.ceil(pt.x + pt.radius));
      const y0 = Math.max(0, Math.floor(pt.y - pt.radius));
      const y1 = Math.min(h - 1, Math.ceil(pt.y + pt.radius));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const dx = x - pt.x;
          const dy = y - pt.y;
          if (dx * dx + dy * dy <= r2) {
            next[y * w + x] = pt.mode === 'add' ? 1 : 0;
          }
        }
      }
    }
    setMaskBytes(next);
    void rebuildMaskOverlay(next, w, h);
  };

  const handleClearMask = async () => {
    if (!image) return;
    const empty = new Uint8Array(image.width * image.height);
    setMaskBytes(empty);
    await rebuildMaskOverlay(empty, image.width, image.height);
  };

  const handleRunCleanup = async () => {
    if (!image || !maskBytes || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const out = await runAiObjectCleanup(
        image.rgba,
        image.width,
        image.height,
        maskBytes,
        textureMatching
      );
      const encoded = await encodeEnhancedImage({
        rgba: out.rgba,
        width: image.width,
        height: image.height,
        format: outFormat,
        quality100: 94,
        preferLossless: outFormat === 'image/png',
      });
      const preview = await rgbaToObjectUrl(out.rgba, image.width, image.height);
      if (afterUrl) URL.revokeObjectURL(afterUrl);
      setAfterUrl(preview);
      setResultBlob(encoded.blob);
      setResultMeta({
        provider: out.provider,
        timeMs: out.inferenceTimeMs,
        editedPixels: out.editedPixels,
      });
      setBrushMode('off');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Object inpainting failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleReset = () => {
    if (image?.originalUrl) URL.revokeObjectURL(image.originalUrl);
    if (maskOverlayUrl) URL.revokeObjectURL(maskOverlayUrl);
    if (afterUrl) URL.revokeObjectURL(afterUrl);
    setImage(null);
    setMaskBytes(null);
    setMaskOverlayUrl(null);
    setAfterUrl(null);
    setResultBlob(null);
    setResultMeta(null);
    setErrorMsg(null);
  };

  const lamaProfile = AI_MODEL_PROFILES.find((p) => p.id === 'lama-inpaint');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            AI Object Cleanup (LaMa Inpainting)
          </h1>
          <p className="text-sm text-[#9999AA]">
            Paint over distracting objects, dates, or blemishes in authorized images and reconstruct surroundings locally with LaMa ONNX.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {isBusy ? (
            <Button
              type="button"
              variant="destructive"
              onClick={() => cancelLamaInpaint()}
              className="min-h-[44px]"
            >
              <Square className="h-4 w-4" />
              Cancel
            </Button>
          ) : (
            image && (
              <Button
                type="button"
                variant="outline"
                onClick={handleReset}
                className="min-h-[44px]"
              >
                <RotateCcw className="h-4 w-4" />
                Reset
              </Button>
            )
          )}
          <Button
            type="button"
            disabled={!image || isBusy}
            onClick={handleRunCleanup}
            className="min-h-[44px]"
          >
            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            Reconstruct Masked Area
          </Button>
        </div>
      </div>

      <Dropzone
        accept="image/*,.png,.jpg,.jpeg,.webp,.avif"
        multiple={false}
        compact={Boolean(image)}
        modeIcon="image"
        title="Drop an image to paint an AI cleanup mask"
        subtitle="Only pixels inside your brush mask are modified; unmasked regions remain preserved cleanly."
        formatsLabel="PNG · JPG · JPEG · WEBP · AVIF"
        error={errorMsg}
        onFilesSelected={(files) => void handleFile(files)}
      />

      {image && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
            <BeforeAfterViewer
              beforeUrl={image.originalUrl}
              afterUrl={afterUrl}
              width={image.width}
              height={image.height}
              maskOverlayUrl={maskOverlayUrl}
              showMaskOverlay={showMask}
              brushMode={brushMode}
              brushRadius={brushRadius}
              onBrushStroke={handleBrushStroke}
              beforeLabel="Original (Paint Mask)"
              afterLabel={resultMeta ? `LaMa (${resultMeta.provider.toUpperCase()})` : 'Clean Output'}
            />

            {resultBlob && resultMeta && (
              <Card>
                <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
                  <div>
                    <p className="flex items-center gap-1.5 font-semibold text-emerald-300">
                      <CheckCircle2 className="h-4 w-4" />
                      Reconstructed {resultMeta.editedPixels.toLocaleString()} px in {resultMeta.timeMs} ms
                    </p>
                    <p className="font-mono text-[#9999AA]">
                      {image.width}×{image.height} · {formatBytes(resultBlob.size)} · Engine: {resultMeta.provider.toUpperCase()}
                    </p>
                  </div>
                  <Button
                    type="button"
                    className="min-h-[44px]"
                    onClick={() => {
                      const ext = outFormat === 'image/webp' ? 'webp' : outFormat === 'image/jpeg' ? 'jpg' : 'png';
                      const base = image.filename.replace(/\.[^.]+$/, '');
                      triggerValidatedDownload(resultBlob, `${base}_cleaned.${ext}`);
                    }}
                  >
                    <Download className="h-4 w-4" />
                    Download Clean Image
                  </Button>
                </CardContent>
              </Card>
            )}
          </div>

          <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Inpainting Mask Brush</CardTitle>
                <CardDescription>
                  Click and drag over objects on the left preview to build the inpainting mask.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                <div className="grid grid-cols-3 gap-2">
                  <Button
                    type="button"
                    variant={brushMode === 'add' ? 'default' : 'outline'}
                    onClick={() => setBrushMode('add')}
                  >
                    <Brush className="h-3.5 w-3.5" />
                    Paint +
                  </Button>
                  <Button
                    type="button"
                    variant={brushMode === 'erase' ? 'secondary' : 'outline'}
                    onClick={() => setBrushMode('erase')}
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    Erase -
                  </Button>
                  <Button
                    type="button"
                    variant={brushMode === 'off' ? 'secondary' : 'outline'}
                    onClick={() => setBrushMode('off')}
                  >
                    Compare
                  </Button>
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-[#9999AA]">Brush Size</span>
                    <span className="font-mono text-[#F8F8FC]">{brushRadius} px</span>
                  </div>
                  <Slider
                    value={[brushRadius]}
                    min={6}
                    max={64}
                    step={2}
                    onValueChange={([v]) => setBrushRadius(v)}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-[#9999AA]">Texture Harmony Strength</span>
                    <span className="font-mono text-[#F8F8FC]">{textureMatching}%</span>
                  </div>
                  <Slider
                    value={[textureMatching]}
                    min={0}
                    max={100}
                    step={5}
                    onValueChange={([v]) => setTextureMatching(v)}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setShowMask((v) => !v)}
                  >
                    {showMask ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    {showMask ? 'Hide Mask' : 'Show Mask'}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => void handleClearMask()}>
                    <RotateCcw className="h-3.5 w-3.5" />
                    Clear Mask
                  </Button>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] text-[#9999AA]">Output Format</label>
                  <select
                    value={outFormat}
                    onChange={(e) => setOutFormat(e.target.value as typeof outFormat)}
                    className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                  >
                    <option value="image/png">PNG (Lossless)</option>
                    <option value="image/webp">WebP</option>
                    <option value="image/jpeg">JPEG</option>
                  </select>
                </div>

                {lamaProfile && (
                  <div className="space-y-1 rounded-xl border border-[#292938] bg-[#0d0d14] p-3 text-[11px] text-[#9999AA]">
                    <p className="flex items-center gap-1.5 font-medium text-[#F8F8FC]">
                      <Info className="h-3.5 w-3.5 text-[#8B5CF6]" />
                      {lamaProfile.name}
                    </p>
                    <p>License: {lamaProfile.license} · {lamaProfile.downloadSize} · {lamaProfile.supportedHardware}</p>
                    <p>{lamaProfile.notes}</p>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
