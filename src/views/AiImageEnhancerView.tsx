import * as React from 'react';
import {
  CheckCircle2,
  Download,
  Info,
  Loader2,
  RotateCcw,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { detectHardwareCapabilities, type HardwareCapabilityProfile } from '@/engine/capabilities';
import { AI_MODEL_PROFILES } from '@/engine/modelLicenses';
import {
  decodeAnyImageFile,
  type DecodedEnhancedImage,
  type EnhancedImageFormat,
} from '@/engine/imageCodec';
import { upscaleDecodedImage, type UpscaledImageResult } from '@/engine/imageUpscalerEngine';
import { BeforeAfterViewer } from '@/components/studio/BeforeAfterViewer';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Slider } from '@/components/ui/slider';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

type RestorePreset = 'restore-1x' | 'denoise-lowlight' | 'crisp-2x' | 'poster-4x';

export function AiImageEnhancerView() {
  const [caps, setCaps] = React.useState<HardwareCapabilityProfile | null>(null);
  const [decoded, setDecoded] = React.useState<DecodedEnhancedImage | null>(null);
  const [preset, setPreset] = React.useState<RestorePreset>('restore-1x');
  const [scaleFactor, setScaleFactor] = React.useState<1 | 2 | 4>(1);
  const [noiseReduction, setNoiseReduction] = React.useState(45);
  const [artifactReduction, setArtifactReduction] = React.useState(55);
  const [detailEnhancement, setDetailEnhancement] = React.useState(40);
  const [exportFormat, setExportFormat] = React.useState<EnhancedImageFormat>('image/png');

  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressMsg, setProgressMsg] = React.useState('');
  const [result, setResult] = React.useState<UpscaledImageResult | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  React.useEffect(() => {
    void detectHardwareCapabilities().then(setCaps);
  }, []);

  React.useEffect(() => {
    return () => {
      if (decoded?.originalUrl) URL.revokeObjectURL(decoded.originalUrl);
      if (result?.previewUrl) URL.revokeObjectURL(result.previewUrl);
    };
  }, [decoded?.originalUrl, result?.previewUrl]);

  const applyPreset = (p: RestorePreset) => {
    setPreset(p);
    if (p === 'restore-1x') {
      setScaleFactor(1);
      setNoiseReduction(45);
      setArtifactReduction(60);
      setDetailEnhancement(40);
    } else if (p === 'denoise-lowlight') {
      setScaleFactor(1);
      setNoiseReduction(80);
      setArtifactReduction(45);
      setDetailEnhancement(25);
    } else if (p === 'crisp-2x') {
      setScaleFactor(2);
      setNoiseReduction(30);
      setArtifactReduction(35);
      setDetailEnhancement(45);
    } else {
      setScaleFactor(4);
      setNoiseReduction(25);
      setArtifactReduction(40);
      setDetailEnhancement(35);
    }
  };

  const handleFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    if (decoded?.originalUrl) URL.revokeObjectURL(decoded.originalUrl);
    if (result?.previewUrl) URL.revokeObjectURL(result.previewUrl);
    setResult(null);
    try {
      setDecoded(await decodeAnyImageFile(f));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to decode image.');
    }
  };

  const handleEnhance = async () => {
    if (!decoded || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setProgressPct(5);
    setProgressMsg('Starting AI enhancement pass...');
    if (result?.previewUrl) URL.revokeObjectURL(result.previewUrl);
    setResult(null);

    try {
      const res = await upscaleDecodedImage(
        decoded,
        {
          scaleFactor,
          noiseReduction,
          artifactReduction,
          detailEnhancement,
          exportFormat,
          qualityTier: 'high',
          preserveAspectRatio: true,
        },
        caps ?? undefined,
        (p) => {
          setProgressPct(p.progressPct);
          setProgressMsg(p.message);
        }
      );
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI image enhancement failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const spanProfile = AI_MODEL_PROFILES.find((m) => m.id === 'span-x2-ch48');
  const esrProfile = AI_MODEL_PROFILES.find((m) => m.id === 'realesr-general-x4v3');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            AI Image Enhancer &amp; Restoration
          </h1>
          <p className="text-sm text-[#9999AA]">
            Clean JPEG compression artifacts, denoise low-light shots, and sharpen or upscale 1×/2×/4× locally with ONNX models.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {decoded && !isBusy && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (decoded?.originalUrl) URL.revokeObjectURL(decoded.originalUrl);
                if (result?.previewUrl) URL.revokeObjectURL(result.previewUrl);
                setDecoded(null);
                setResult(null);
                setErrorMsg(null);
                setProgressPct(0);
                setProgressMsg('');
              }}
              className="min-h-[44px]"
            >
              <RotateCcw className="h-4 w-4" />
              Reset
            </Button>
          )}
          <Button
            type="button"
            disabled={!decoded || isBusy}
            onClick={handleEnhance}
            className="min-h-[44px]"
          >
            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
            Enhance Image
          </Button>
        </div>
      </div>

      <Dropzone
        accept="image/*,.png,.jpg,.jpeg,.webp,.avif"
        multiple={false}
        compact={Boolean(decoded)}
        modeIcon="image"
        title="Drop a compressed or noisy image to enhance locally"
        subtitle="Applies neural de-artifacting, bilateral noise reduction, and super-resolution in your browser."
        formatsLabel="PNG · JPG · JPEG · WEBP · AVIF"
        error={errorMsg}
        onFilesSelected={(files) => void handleFile(files)}
      />

      {decoded && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
            <BeforeAfterViewer
              beforeUrl={decoded.originalUrl}
              afterUrl={result?.previewUrl ?? null}
              width={result?.outputWidth ?? decoded.width}
              height={result?.outputHeight ?? decoded.height}
              beforeLabel={`Original (${decoded.width}×${decoded.height})`}
              afterLabel={result ? `${result.outputWidth}×${result.outputHeight} · ${result.provider.toUpperCase()}` : 'Enhanced'}
            />

            {isBusy && (
              <div className="space-y-1.5 rounded-xl border border-[#292938] bg-[#12121A] p-4">
                <div className="flex justify-between font-mono text-xs text-[#9999AA]">
                  <span>{progressMsg}</span>
                  <span>{progressPct}%</span>
                </div>
                <Progress value={progressPct} />
              </div>
            )}

            {result && (
              <Card>
                <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
                  <div>
                    <p className="flex items-center gap-1.5 font-semibold text-emerald-300">
                      <CheckCircle2 className="h-4 w-4" />
                      {result.modelName} · {result.provider.toUpperCase()}
                    </p>
                    <p className="font-mono text-[#9999AA]">
                      {result.originalWidth}×{result.originalHeight} → {result.outputWidth}×{result.outputHeight} ·{' '}
                      {formatBytes(result.outputSizeBytes)} · {result.processingTimeMs} ms
                    </p>
                  </div>
                  <Button
                    type="button"
                    className="min-h-[44px]"
                    onClick={() => triggerValidatedDownload(result.blob, result.outputFilename)}
                  >
                    <Download className="h-4 w-4" />
                    Download {result.outputFormatLabel}
                  </Button>
                </CardContent>
              </Card>
            )}
          </div>

          <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Sparkles className="h-4 w-4 text-[#8B5CF6]" />
                  Restoration Presets &amp; Tuning
                </CardTitle>
                <CardDescription>
                  Note: AI enhancement clarifies patterns cleanly without claiming to invent hidden original details.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['restore-1x', '1× Photo Restore'],
                      ['denoise-lowlight', 'Low-Light Denoise'],
                      ['crisp-2x', '2× SPAN Crisp'],
                      ['poster-4x', '4× Real-ESRGAN'],
                    ] as const
                  ).map(([id, label]) => (
                    <Button
                      key={id}
                      type="button"
                      size="sm"
                      variant={preset === id ? 'secondary' : 'outline'}
                      onClick={() => applyPreset(id)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>

                {(
                  [
                    ['Noise Reduction', noiseReduction, setNoiseReduction],
                    ['Compression Artifact Removal', artifactReduction, setArtifactReduction],
                    ['Crisp Detail Enhancement', detailEnhancement, setDetailEnhancement],
                  ] as const
                ).map(([label, val, setter]) => (
                  <div key={label} className="space-y-1">
                    <div className="flex justify-between">
                      <span className="text-[#9999AA]">{label}</span>
                      <span className="font-mono text-[#F8F8FC]">{val}%</span>
                    </div>
                    <Slider value={[val]} min={0} max={100} step={5} onValueChange={([v]) => setter(v)} />
                  </div>
                ))}

                <div className="space-y-1">
                  <label className="block text-[11px] text-[#9999AA]">Export Format</label>
                  <select
                    value={exportFormat}
                    onChange={(e) => setExportFormat(e.target.value as EnhancedImageFormat)}
                    className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                  >
                    <option value="image/png">PNG (Lossless)</option>
                    <option value="image/webp">WebP</option>
                    <option value="image/avif">AVIF</option>
                    <option value="image/jpeg">JPEG</option>
                  </select>
                </div>

                {spanProfile && esrProfile && (
                  <div className="space-y-1 rounded-xl border border-[#292938] bg-[#0d0d14] p-3 text-[11px] text-[#9999AA]">
                    <p className="flex items-center gap-1.5 font-medium text-[#F8F8FC]">
                      <Info className="h-3.5 w-3.5 text-[#8B5CF6]" />
                      Active Neural Weights
                    </p>
                    <p>• {spanProfile.name} ({spanProfile.license}, {spanProfile.downloadSize})</p>
                    <p>• {esrProfile.name} ({esrProfile.license}, {esrProfile.downloadSize})</p>
                    <div className="pt-1 flex gap-1.5">
                      <Badge variant={caps?.hasWebGPU ? 'blue' : 'secondary'}>
                        {caps?.hasWebGPU ? 'WebGPU Ready' : 'WASM CPU Mode'}
                      </Badge>
                      <Badge variant="secondary">{scaleFactor}× Scale</Badge>
                    </div>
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
