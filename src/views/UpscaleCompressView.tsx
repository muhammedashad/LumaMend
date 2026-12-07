import * as React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  Loader2,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import {
  detectHardwareCapabilities,
  evaluateUpscaleFeasibility,
  type HardwareCapabilityProfile,
  type VideoEncoderChoice,
} from '@/engine/capabilities';
import type { EnhancedImageFormat, ExportQualityTier } from '@/engine/imageCodec';
import {
  runUpscaleCompressImageWorkflow,
  runUpscaleCompressVideoWorkflow,
  type UpscaleCompressImageResult,
  type UpscaleCompressVideoResult,
} from '@/engine/upscaleCompressEngine';
import {
  inspectVideoForEnhancement,
  resolveAspectPreservedVideoSize,
  validateEnhancedVideoFile,
  type EnhancedVideoProgress,
  type EnhancedVideoSourceInfo,
  type VideoResolutionPreset,
} from '@/engine/videoEnhancementShared';
import { BeforeAfterViewer } from '@/components/studio/BeforeAfterViewer';
import { Dropzone } from '@/components/studio/Dropzone';
import { SharedExportSettingsPanel } from '@/components/studio/SharedExportSettingsPanel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function UpscaleCompressView() {
  const [file, setFile] = React.useState<File | null>(null);
  const [mediaKind, setMediaKind] = React.useState<'image' | 'video' | null>(null);
  const [originalUrl, setOriginalUrl] = React.useState<string | null>(null);
  const [srcImageDims, setSrcImageDims] = React.useState<{ w: number; h: number } | null>(null);
  const [videoMeta, setVideoMeta] = React.useState<EnhancedVideoSourceInfo | null>(null);
  const [caps, setCaps] = React.useState<HardwareCapabilityProfile | null>(null);

  // Image workflow options
  const [imgScale, setImgScale] = React.useState<1 | 2 | 4>(2);
  const [autoCompareWebpAvif, setAutoCompareWebpAvif] = React.useState(true);
  const [imgFormat, setImgFormat] = React.useState<EnhancedImageFormat>('image/avif');
  const [imgCompressionMode, setImgCompressionMode] = React.useState<'quality' | 'target-size'>('quality');
  const [imgTargetKb, setImgTargetKb] = React.useState(600);
  const [imgQuality, setImgQuality] = React.useState(86);

  // Video workflow options
  const [vidPreset, setVidPreset] = React.useState<VideoResolutionPreset>('1080p');
  const [vidCodec, setVidCodec] = React.useState<VideoEncoderChoice>('h265');
  const [qualityTier, setQualityTier] = React.useState<ExportQualityTier>('high');
  const [useNeuralPerFrame, setUseNeuralPerFrame] = React.useState(true);

  const [isRunning, setIsRunning] = React.useState(false);
  const [stepLabel, setStepLabel] = React.useState('');
  const [progressPct, setProgressPct] = React.useState(0);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [imageResult, setImageResult] = React.useState<UpscaleCompressImageResult | null>(null);
  const [videoResult, setVideoResult] = React.useState<UpscaleCompressVideoResult | null>(null);
  const cancelVideoRef = React.useRef<(() => void) | null>(null);

  const urlTracker = React.useRef<{ orig: string | null; imgOut: string | null; vidOut: string | null }>({
    orig: null,
    imgOut: null,
    vidOut: null,
  });
  React.useEffect(() => {
    urlTracker.current = {
      orig: originalUrl,
      imgOut: imageResult?.compressed.previewUrl ?? null,
      vidOut: videoResult?.result.url ?? null,
    };
  }, [originalUrl, imageResult, videoResult]);

  React.useEffect(() => {
    void detectHardwareCapabilities().then((hw) => {
      setCaps(hw);
      if (!hw.videoCodecs.h265.supported) {
        if (hw.videoCodecs.av1.supported) setVidCodec('av1');
        else setVidCodec('h264');
      }
    });
    return () => {
      if (urlTracker.current.orig) URL.revokeObjectURL(urlTracker.current.orig);
      if (urlTracker.current.imgOut) URL.revokeObjectURL(urlTracker.current.imgOut);
      if (urlTracker.current.vidOut) URL.revokeObjectURL(urlTracker.current.vidOut);
    };
  }, []);

  const handleFileSelected = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    handleReset();
    setFile(f);
    setOriginalUrl(URL.createObjectURL(f));

    if (validateEnhancedVideoFile(f).valid) {
      setMediaKind('video');
      try {
        const meta = await inspectVideoForEnhancement(f);
        setVideoMeta(meta);
        setVidPreset(meta.height < 1080 ? '1080p' : '2x');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to read video metadata.');
      }
    } else {
      setMediaKind('image');
      try {
        const bmp = await createImageBitmap(f);
        setSrcImageDims({ w: bmp.width, h: bmp.height });
        bmp.close();
      } catch {
        setErrorMsg('Unsupported or corrupted media file.');
      }
    }
  };

  const handleReset = () => {
    cancelVideoRef.current?.();
    if (originalUrl) URL.revokeObjectURL(originalUrl);
    if (imageResult?.compressed.previewUrl) URL.revokeObjectURL(imageResult.compressed.previewUrl);
    if (videoResult?.result.url) URL.revokeObjectURL(videoResult.result.url);
    setFile(null);
    setMediaKind(null);
    setOriginalUrl(null);
    setSrcImageDims(null);
    setVideoMeta(null);
    setImageResult(null);
    setVideoResult(null);
    setErrorMsg(null);
    setProgressPct(0);
    setStepLabel('');
  };

  const runWorkflow = async () => {
    if (!file || !mediaKind) return;
    setIsRunning(true);
    setErrorMsg(null);
    if (imageResult?.compressed.previewUrl) URL.revokeObjectURL(imageResult.compressed.previewUrl);
    if (videoResult?.result.url) URL.revokeObjectURL(videoResult.result.url);
    setImageResult(null);
    setVideoResult(null);

    try {
      if (mediaKind === 'image') {
        const out = await runUpscaleCompressImageWorkflow(
          file,
          {
            scaleFactor: imgScale,
            noiseReduction: 20,
            artifactReduction: 35,
            detailEnhancement: 30,
            compressionFormat: autoCompareWebpAvif ? 'auto-smallest' : imgFormat,
            compressionMode: imgCompressionMode,
            qualityTier,
            qualityValue: imgQuality,
            targetSizeValue: imgTargetKb,
            targetSizeUnit: 'KB',
            minAcceptableQuality: 45,
          },
          caps ?? undefined,
          (label, pct) => {
            setStepLabel(label);
            setProgressPct(pct);
          }
        );
        setImageResult(out);
      } else if (videoMeta) {
        const out = await runUpscaleCompressVideoWorkflow(
          file,
          videoMeta,
          {
            scaleFactor: vidPreset === 'original' ? 1 : vidPreset === '4x' ? 4 : 2,
            resolutionPreset: vidPreset,
            codecChoice: vidCodec,
            qualityTier,
            useNeuralPerFrame,
            temporalStrength: 0.36,
            preserveAudioPassthrough: true,
          },
          caps ?? undefined,
          {
            onProgress: (p: EnhancedVideoProgress) => {
              setStepLabel(p.stageLabel);
              setProgressPct(Math.round(p.progress * 100));
            },
            onCancelReady: (fn) => {
              cancelVideoRef.current = fn;
            },
          }
        );
        setVideoResult(out);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upscale + Compress workflow failed.');
    } finally {
      cancelVideoRef.current = null;
      setIsRunning(false);
    }
  };

  const imgFeasibility =
    mediaKind === 'image' && srcImageDims && caps
      ? evaluateUpscaleFeasibility('image', srcImageDims.w, srcImageDims.h, imgScale, caps)
      : null;

  const vidDims =
    mediaKind === 'video' && videoMeta
      ? resolveAspectPreservedVideoSize(videoMeta.width, videoMeta.height, vidPreset)
      : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
              Upscale + Compress
            </h1>
            <Badge variant="default">
              <Sparkles className="h-3 w-3" />
              Combined Enhancement &amp; Optimization Pipeline
            </Badge>
          </div>
          <p className="mt-1 text-sm text-[#9999AA]">
            AI-upscale images or videos first, then optimize file size with format comparison (WebP vs AVIF) or H.265/AV1 encoding while preserving quality.
          </p>
        </div>

        {file && (
          <Button type="button" variant="outline" size="sm" onClick={handleReset} disabled={isRunning}>
            <RotateCcw className="h-3.5 w-3.5" />
            New File
          </Button>
        )}
      </div>

      {!file ? (
        <Dropzone
          accept="image/png,image/jpeg,image/webp,video/mp4,video/webm,video/quicktime,.png,.jpg,.jpeg,.webp,.mp4,.webm,.mov"
          multiple={false}
          title="Drop an image or video to Upscale + Compress"
          subtitle="Automatically chains AI Super-Resolution into WebP/AVIF format comparison (images) or H.265/AV1 compression (videos). Final file size depends on scene complexity."
          formatsLabel="PNG · JPG · WEBP · MP4 · WEBM · MOV"
          onFilesSelected={(files) => void handleFileSelected(files)}
        />
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] min-w-0">
          {/* Preview & Format Comparison */}
          <div className="space-y-4 min-w-0">
            {mediaKind === 'image' && originalUrl && (
              <BeforeAfterViewer
                beforeUrl={originalUrl}
                afterUrl={imageResult?.compressed.previewUrl ?? null}
                width={
                  imageResult?.compressed.outputWidth ?? (srcImageDims ? srcImageDims.w * imgScale : 1200)
                }
                height={
                  imageResult?.compressed.outputHeight ?? (srcImageDims ? srcImageDims.h * imgScale : 800)
                }
                beforeLabel={`Original (${formatBytes(file.size)})`}
                afterLabel={
                  imageResult
                    ? `${imageResult.compressed.outputFormatLabel} (${formatBytes(imageResult.compressed.outputSizeBytes)})`
                    : 'Upscaled + Compressed'
                }
              />
            )}

            {mediaKind === 'video' && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Original vs Upscaled + Compressed Video</CardTitle>
                </CardHeader>
                <CardContent className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <span className="block text-xs text-[#9999AA]">
                      Original ({videoMeta ? `${videoMeta.width}×${videoMeta.height}` : '...'} · {formatBytes(file.size)})
                    </span>
                    {originalUrl && (
                      <video
                        src={originalUrl}
                        controls
                        className="max-h-72 w-full rounded-xl border border-[#292938] bg-black"
                      />
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <span className="block text-xs text-emerald-300">
                      {videoResult
                        ? `Output (${videoResult.result.outputWidth}×${videoResult.result.outputHeight} · ${videoResult.result.outputCodecLabel} · ${formatBytes(videoResult.result.outputSizeBytes)})`
                        : 'Combined Pipeline Output'}
                    </span>
                    {videoResult ? (
                      <video
                        src={videoResult.result.url}
                        controls
                        className="max-h-72 w-full rounded-xl border border-emerald-500/45 bg-black"
                      />
                    ) : (
                      <div className="flex h-52 items-center justify-center rounded-xl border border-dashed border-[#292938] bg-[#0b0b10] text-xs text-[#9999AA]">
                        Run workflow to generate &amp; verify combined output
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            {imageResult && imageResult.formatComparison.length > 0 && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Format Quality vs File Size Comparison</CardTitle>
                  <CardDescription>
                    Evaluated after {imageResult.upscaledWidth}×{imageResult.upscaledHeight} AI upscaling via{' '}
                    {imageResult.modelName}.
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-2.5 sm:grid-cols-2">
                  {imageResult.formatComparison.map((c) => (
                    <div
                      key={c.mimeType}
                      className={`rounded-xl border p-3 text-xs ${
                        c.selected
                          ? 'border-emerald-500/50 bg-emerald-500/10'
                          : 'border-[#292938] bg-[#0e0e15]'
                      }`}
                    >
                      <div className="flex items-center justify-between font-semibold">
                        <span className="text-[#F8F8FC]">{c.label}</span>
                        {c.selected && <Badge variant="success">Selected Smallest Acceptable</Badge>}
                      </div>
                      <p className="mt-1 font-mono text-[#C3CAFF]">
                        {formatBytes(c.sizeBytes)} · PSNR {c.psnrDb} dB
                      </p>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}

            {(imageResult?.compressed.warnings || videoResult?.result.warnings)?.map((w, i) => (
              <div
                key={i}
                className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{w}</span>
              </div>
            ))}
          </div>

          {/* Right controls */}
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Combined Workflow Stages</CardTitle>
                <CardDescription>
                  1. AI Neural Upscale <ArrowRight className="inline h-3 w-3" /> 2. Compression &amp; Validation
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {mediaKind === 'image' ? (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      {([1, 2, 4] as const).map((factor) => (
                        <button
                          key={factor}
                          type="button"
                          onClick={() => setImgScale(factor)}
                          className={`rounded-xl border px-3 py-2 text-left text-xs cursor-pointer ${
                            imgScale === factor
                              ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                              : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                          }`}
                        >
                          <span className="block font-semibold">
                            {factor === 1 ? '1× Restore' : `${factor}× Upscale`}
                          </span>
                          <span className="text-[10px] opacity-80">
                            {srcImageDims ? `${srcImageDims.w * factor}×${srcImageDims.h * factor}` : ''}
                          </span>
                        </button>
                      ))}
                    </div>

                    {imgFeasibility && !imgFeasibility.allowed && (
                      <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                        {imgFeasibility.reason}
                      </div>
                    )}

                    <div className="flex items-center justify-between rounded-xl border border-[#292938] bg-[#0d0d14] px-3 py-2.5">
                      <div>
                        <span className="block text-xs font-medium text-[#F8F8FC]">
                          Compare WebP vs AVIF &amp; Pick Smallest Acceptable
                        </span>
                        <span className="block text-[10px] text-[#9999AA]">
                          Encodes both formats and selects the smallest output passing PSNR checks.
                        </span>
                      </div>
                      <Switch
                        checked={autoCompareWebpAvif}
                        onCheckedChange={setAutoCompareWebpAvif}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-[#9999AA]">
                        Target Upscaled Video Resolution (Aspect Locked)
                      </label>
                      <div className="grid grid-cols-3 gap-2">
                        {(
                          [
                            { id: '1080p', label: '1080p Full HD' },
                            { id: '2x', label: '2× Source' },
                            { id: '1440p', label: '1440p QHD' },
                            { id: 'original', label: '1× Enhance' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setVidPreset(opt.id)}
                            className={`min-h-[44px] sm:min-h-0 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                              vidPreset === opt.id
                                ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC]'
                                : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between rounded-xl border border-[#292938] bg-[#0d0d14] px-3 py-2.5">
                      <div>
                        <span className="block text-xs font-medium text-[#F8F8FC]">
                          Neural Per-Frame AI Inference
                        </span>
                        <span className="block text-[10px] text-[#9999AA]">
                          Toggle off for faster temporal hardware Lanczos-3 on long videos.
                        </span>
                      </div>
                      <Switch checked={useNeuralPerFrame} onCheckedChange={setUseNeuralPerFrame} />
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <SharedExportSettingsPanel
              mediaKind={mediaKind === 'video' ? 'video' : 'image'}
              imageFormat={imgFormat}
              onImageFormatChange={(f) => {
                setAutoCompareWebpAvif(false);
                setImgFormat(f);
              }}
              videoCodec={vidCodec}
              onVideoCodecChange={setVidCodec}
              capabilities={caps}
              qualityTier={qualityTier}
              onQualityTierChange={setQualityTier}
              metrics={{
                originalSizeBytes: file.size,
                estimatedOutputSizeLabel:
                  mediaKind === 'image' && autoCompareWebpAvif
                    ? 'Comparing WebP & AVIF'
                    : 'Auto-calculated',
                actualOutputSizeBytes:
                  mediaKind === 'image'
                    ? imageResult?.compressed.outputSizeBytes
                    : videoResult?.result.outputSizeBytes,
                originalDimensions:
                  mediaKind === 'image' && srcImageDims
                    ? `${srcImageDims.w}×${srcImageDims.h}`
                    : videoMeta
                      ? `${videoMeta.width}×${videoMeta.height}`
                      : undefined,
                outputDimensions:
                  mediaKind === 'image' && srcImageDims
                    ? `${srcImageDims.w * imgScale}×${srcImageDims.h * imgScale}`
                    : vidDims
                      ? `${vidDims.width}×${vidDims.height}`
                      : undefined,
                processingTimeMs:
                  mediaKind === 'image'
                    ? imageResult?.totalProcessingTimeMs
                    : videoResult?.totalProcessingTimeMs,
                isLossless:
                  mediaKind === 'image' ? imageResult?.compressed.isLossless : false,
              }}
              extraControls={
                mediaKind === 'image' ? (
                  <div className="space-y-3 border-t border-[#292938] pt-3">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setImgCompressionMode('quality')}
                        className={`min-h-[44px] sm:min-h-0 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                          imgCompressionMode === 'quality'
                            ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                            : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                        }`}
                      >
                        Quality Slider (Q{imgQuality})
                      </button>
                      <button
                        type="button"
                        onClick={() => setImgCompressionMode('target-size')}
                        className={`min-h-[44px] sm:min-h-0 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                          imgCompressionMode === 'target-size'
                            ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                            : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                        }`}
                      >
                        Target KB ({imgTargetKb} KB)
                      </button>
                    </div>
                    {imgCompressionMode === 'quality' ? (
                      <Slider
                        value={[imgQuality]}
                        min={30}
                        max={98}
                        step={2}
                        onValueChange={(v) => setImgQuality(v[0] ?? 86)}
                      />
                    ) : (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-[#9999AA]">Target KB:</span>
                        <input
                          type="number"
                          min={20}
                          max={20000}
                          value={imgTargetKb}
                          onChange={(e) => setImgTargetKb(Math.max(20, Number(e.target.value) || 600))}
                          className="w-24 rounded-lg border border-[#292938] bg-[#12121A] px-2.5 py-1 font-mono text-xs text-[#F8F8FC]"
                        />
                      </div>
                    )}
                  </div>
                ) : undefined
              }
            />

            {isRunning && (
              <Card>
                <CardContent className="p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#F8F8FC]">{stepLabel || 'Running workflow...'}</span>
                    <span className="font-mono text-[#D8C7FF]">{progressPct}%</span>
                  </div>
                  <Progress value={progressPct} />
                </CardContent>
              </Card>
            )}

            {errorMsg && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}

            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                size="lg"
                className="flex-1"
                disabled={isRunning || (imgFeasibility ? !imgFeasibility.allowed : false)}
                onClick={() => void runWorkflow()}
              >
                {isRunning ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                {isRunning ? 'Executing Pipeline...' : 'Run Upscale + Compress'}
              </Button>

              {isRunning && mediaKind === 'video' && (
                <Button type="button" size="lg" variant="outline" onClick={() => cancelVideoRef.current?.()}>
                  Cancel
                </Button>
              )}

              {imageResult && (
                <Button
                  type="button"
                  size="lg"
                  variant="secondary"
                  onClick={() =>
                    triggerValidatedDownload(
                      imageResult.compressed.blob,
                      imageResult.compressed.outputFilename
                    )
                  }
                >
                  <Download className="h-4 w-4 text-emerald-400" />
                  Download ({formatBytes(imageResult.compressed.outputSizeBytes)})
                </Button>
              )}

              {videoResult && (
                <Button
                  type="button"
                  size="lg"
                  variant="secondary"
                  onClick={() =>
                    triggerValidatedDownload(videoResult.result.blob, videoResult.result.outputFilename)
                  }
                >
                  <Download className="h-4 w-4 text-emerald-400" />
                  Download ({formatBytes(videoResult.result.outputSizeBytes)})
                </Button>
              )}
            </div>

            {(imageResult || videoResult) && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  {imageResult
                    ? `Upscaled to ${imageResult.upscaledWidth}×${imageResult.upscaledHeight} → Exported as ${imageResult.compressed.outputFormatLabel} (${formatBytes(imageResult.compressed.outputSizeBytes)}, PSNR ${imageResult.compressed.measuredPsnrDb} dB).`
                    : `Upscaled & compressed to ${videoResult!.result.outputWidth}×${videoResult!.result.outputHeight} ${videoResult!.result.outputCodecLabel} (${formatBytes(videoResult!.result.outputSizeBytes)}) with preserved timing & audio.`}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
