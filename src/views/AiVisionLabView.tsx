import * as React from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  Info,
  Layers,
  Loader2,
  Mountain,
  RotateCcw,
  ShieldCheck,
  Square,
  Zap,
} from 'lucide-react';
import { AI_MODEL_PROFILES } from '@/engine/modelLicenses';
import { decodeStudioImageFile, type DecodedStudioImage } from '@/engine/imageStudioEngine';
import { encodeEnhancedImage, rgbaToObjectUrl } from '@/engine/imageCodec';
import {
  cancelActiveAiJobs,
  runAiDepthEstimation,
  runAiImageSegmentation,
  type AiSegmentSummary,
  type TfExecutionProvider,
} from '@/engine/aiLabEngine';
import { BeforeAfterViewer } from '@/components/studio/BeforeAfterViewer';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function AiVisionLabView() {
  const [tab, setTab] = React.useState<'depth' | 'segment' | 'models'>('depth');
  const [image, setImage] = React.useState<DecodedStudioImage | null>(null);
  const [depthPalette, setDepthPalette] = React.useState<'inferno' | 'grayscale'>('inferno');
  const [forceCpu, setForceCpu] = React.useState(false);

  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressMsg, setProgressMsg] = React.useState('');
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [depthRes, setDepthRes] = React.useState<{
    blob: Blob;
    previewUrl: string;
    provider: TfExecutionProvider;
    timeMs: number;
  } | null>(null);

  const [segRes, setSegRes] = React.useState<{
    blob: Blob;
    previewUrl: string;
    segments: AiSegmentSummary[];
    provider: TfExecutionProvider;
    timeMs: number;
  } | null>(null);

  React.useEffect(() => {
    return () => {
      if (image?.originalUrl) URL.revokeObjectURL(image.originalUrl);
      if (depthRes?.previewUrl) URL.revokeObjectURL(depthRes.previewUrl);
      if (segRes?.previewUrl) URL.revokeObjectURL(segRes.previewUrl);
    };
  }, [image?.originalUrl, depthRes?.previewUrl, segRes?.previewUrl]);

  const handleFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    if (image?.originalUrl) URL.revokeObjectURL(image.originalUrl);
    if (depthRes?.previewUrl) URL.revokeObjectURL(depthRes.previewUrl);
    if (segRes?.previewUrl) URL.revokeObjectURL(segRes.previewUrl);
    setDepthRes(null);
    setSegRes(null);
    try {
      setImage(await decodeStudioImageFile(f));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to decode image.');
    }
  };

  const handleRunDepth = async () => {
    if (!image || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setProgressPct(8);
    setProgressMsg('Loading Depth Anything V2 Small (26 MB)...');
    try {
      const out = await runAiDepthEstimation(
        image.rgba,
        image.width,
        image.height,
        depthPalette,
        forceCpu,
        (ev) => {
          setProgressPct(ev.progressPct);
          setProgressMsg(ev.message);
        }
      );
      const enc = await encodeEnhancedImage({
        rgba: out.rgba,
        width: out.width,
        height: out.height,
        format: 'image/png',
        quality100: 100,
        preferLossless: true,
      });
      const previewUrl = await rgbaToObjectUrl(out.rgba, out.width, out.height);
      if (depthRes?.previewUrl) URL.revokeObjectURL(depthRes.previewUrl);
      setDepthRes({
        blob: enc.blob,
        previewUrl,
        provider: out.provider,
        timeMs: out.inferenceTimeMs,
      });
      setProgressPct(100);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Depth estimation failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunSegment = async () => {
    if (!image || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setProgressPct(8);
    setProgressMsg('Loading DETR Panoptic Segmentation (42.4 MB)...');
    try {
      const out = await runAiImageSegmentation(
        image.rgba,
        image.width,
        image.height,
        forceCpu,
        (ev) => {
          setProgressPct(ev.progressPct);
          setProgressMsg(ev.message);
        }
      );
      const enc = await encodeEnhancedImage({
        rgba: out.overlayRgba,
        width: out.width,
        height: out.height,
        format: 'image/png',
        quality100: 100,
        preferLossless: true,
      });
      const previewUrl = await rgbaToObjectUrl(out.overlayRgba, out.width, out.height);
      if (segRes?.previewUrl) URL.revokeObjectURL(segRes.previewUrl);
      setSegRes({
        blob: enc.blob,
        previewUrl,
        segments: out.segments,
        provider: out.provider,
        timeMs: out.inferenceTimeMs,
      });
      setProgressPct(100);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Segmentation failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleReset = () => {
    if (image?.originalUrl) URL.revokeObjectURL(image.originalUrl);
    if (depthRes?.previewUrl) URL.revokeObjectURL(depthRes.previewUrl);
    if (segRes?.previewUrl) URL.revokeObjectURL(segRes.previewUrl);
    setImage(null);
    setDepthRes(null);
    setSegRes(null);
    setErrorMsg(null);
    setProgressPct(0);
    setProgressMsg('');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            AI Vision Lab (Depth, Segmentation &amp; Model Profiles)
          </h1>
          <p className="text-sm text-[#9999AA]">
            On-demand WebGPU/WASM vision inference using verified Apache-2.0 open-source Transformers.js models.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isBusy ? (
            <Button
              type="button"
              variant="destructive"
              onClick={() => cancelActiveAiJobs()}
              className="min-h-[44px]"
            >
              <Square className="h-4 w-4" />
              Cancel Inference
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
        </div>
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="depth">
            <Mountain className="h-3.5 w-3.5 mr-1.5" />
            Depth Map
          </TabsTrigger>
          <TabsTrigger value="segment">
            <Layers className="h-3.5 w-3.5 mr-1.5" />
            Segmentation
          </TabsTrigger>
          <TabsTrigger value="models">
            <ShieldCheck className="h-3.5 w-3.5 mr-1.5" />
            Model Profiles
          </TabsTrigger>
        </TabsList>

        {(tab === 'depth' || tab === 'segment') && (
          <div className="pt-4 space-y-4">
            <Dropzone
              accept="image/*,.png,.jpg,.jpeg,.webp"
              multiple={false}
              compact={Boolean(image)}
              modeIcon="image"
              title="Drop an image for depth estimation or object segmentation"
              subtitle="Models download strictly when invoked and remain cached in your browser."
              formatsLabel="PNG · JPG · JPEG · WEBP"
              error={errorMsg}
              onFilesSelected={(files) => void handleFile(files)}
            />
          </div>
        )}

        <TabsContent value="depth" className="pt-4 space-y-4">
          {image && (
            <div className="grid gap-6 lg:grid-cols-12">
              <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
                <BeforeAfterViewer
                  beforeUrl={image.originalUrl}
                  afterUrl={depthRes?.previewUrl ?? null}
                  width={image.width}
                  height={image.height}
                  beforeLabel="Original"
                  afterLabel={depthRes ? `Depth Map (${depthRes.provider.toUpperCase()})` : 'Run Depth Map'}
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
              </div>
              <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">Depth Anything V2 Small</CardTitle>
                    <CardDescription>Apache-2.0 · 26.0 MB · On-demand WebGPU/WASM</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        variant={depthPalette === 'inferno' ? 'secondary' : 'outline'}
                        onClick={() => setDepthPalette('inferno')}
                      >
                        Inferno Colormap
                      </Button>
                      <Button
                        type="button"
                        variant={depthPalette === 'grayscale' ? 'secondary' : 'outline'}
                        onClick={() => setDepthPalette('grayscale')}
                      >
                        Grayscale Z-Map
                      </Button>
                    </div>
                    <label className="flex min-h-[44px] items-center justify-between rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2 cursor-pointer">
                      <span>Force CPU WASM Fallback</span>
                      <input
                        type="checkbox"
                        checked={forceCpu}
                        onChange={(e) => setForceCpu(e.target.checked)}
                        className="h-4 w-4 accent-[#8B5CF6]"
                      />
                    </label>
                    <Button
                      type="button"
                      disabled={isBusy}
                      onClick={handleRunDepth}
                      className="min-h-[44px] w-full"
                    >
                      {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mountain className="h-4 w-4" />}
                      Estimate Depth Map
                    </Button>
                    {depthRes && (
                      <div className="space-y-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3">
                        <div className="flex items-center justify-between font-medium text-emerald-300">
                          <span className="flex items-center gap-1.5">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Done in {depthRes.timeMs} ms
                          </span>
                          <Badge variant={depthRes.provider === 'webgpu' ? 'blue' : 'secondary'}>
                            {depthRes.provider === 'webgpu' ? <Zap className="h-3 w-3" /> : <Cpu className="h-3 w-3" />}
                            {depthRes.provider.toUpperCase()}
                          </Badge>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          className="min-h-[44px] w-full"
                          onClick={() =>
                            triggerValidatedDownload(
                              depthRes.blob,
                              `${image.filename.replace(/\.[^.]+$/, '')}_depth.png`
                            )
                          }
                        >
                          <Download className="h-4 w-4" />
                          Download Depth Map ({formatBytes(depthRes.blob.size)})
                        </Button>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="segment" className="pt-4 space-y-4">
          {image && (
            <div className="grid gap-6 lg:grid-cols-12">
              <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
                <BeforeAfterViewer
                  beforeUrl={image.originalUrl}
                  afterUrl={segRes?.previewUrl ?? null}
                  width={image.width}
                  height={image.height}
                  beforeLabel="Original"
                  afterLabel={segRes ? `Segments (${segRes.segments.length})` : 'Run Segmentation'}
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
              </div>
              <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">DETR Panoptic Segmentation</CardTitle>
                    <CardDescription>Apache-2.0 · 42.4 MB · Instance &amp; Semantic Masks</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4 text-xs">
                    <Button
                      type="button"
                      disabled={isBusy}
                      onClick={handleRunSegment}
                      className="min-h-[44px] w-full"
                    >
                      {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Layers className="h-4 w-4" />}
                      Run Panoptic Segmentation
                    </Button>
                    {segRes && (
                      <div className="space-y-3">
                        <div className="flex flex-wrap gap-1.5">
                          {segRes.segments.map((seg) => (
                            <Badge key={seg.id} variant="secondary" className="gap-1.5 font-mono text-[11px]">
                              <span
                                className="h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: `rgb(${seg.color.join(',')})` }}
                              />
                              {seg.label} ({seg.score}% · {seg.areaPct}%)
                            </Badge>
                          ))}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          className="min-h-[44px] w-full"
                          onClick={() =>
                            triggerValidatedDownload(
                              segRes.blob,
                              `${image.filename.replace(/\.[^.]+$/, '')}_segments.png`
                            )
                          }
                        >
                          <Download className="h-4 w-4" />
                          Download Mask Overlay PNG
                        </Button>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="models" className="pt-4">
          <div className="grid gap-3 md:grid-cols-2">
            {AI_MODEL_PROFILES.map((m) => (
              <Card key={m.id}>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-sm">{m.name}</CardTitle>
                    <Badge variant="success" className="text-[10px]">
                      {m.license}
                    </Badge>
                  </div>
                  <CardDescription className="text-xs">{m.task}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-1 text-[11px] text-[#9999AA]">
                  <p className="flex items-start gap-1.5">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#8B5CF6]" />
                    <span>
                      <strong>Source:</strong> {m.source} ({m.version})
                    </span>
                  </p>
                  <p>
                    <strong>Download Size:</strong> {m.downloadSize} · <strong>Hardware:</strong>{' '}
                    {m.supportedHardware}
                  </p>
                  <p>
                    <strong>Input Dims:</strong> {m.supportedInputDimensions}
                  </p>
                  <p>{m.notes}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
