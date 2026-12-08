import * as React from 'react';
import JSZip from 'jszip';
import {
  Archive,
  CheckCircle2,
  Cpu,
  Download,
  Eraser,
  Info,
  Loader2,
  RotateCcw,
  Square,
  Zap,
} from 'lucide-react';
import { AI_MODEL_PROFILES } from '@/engine/modelLicenses';
import {
  decodeStudioImageFile,
  type DecodedStudioImage,
} from '@/engine/imageStudioEngine';
import { encodeEnhancedImage, rgbaToObjectUrl } from '@/engine/imageCodec';
import {
  cancelActiveAiJobs,
  runAiBackgroundRemoval,
  type TfExecutionProvider,
} from '@/engine/aiLabEngine';
import { BeforeAfterViewer } from '@/components/studio/BeforeAfterViewer';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

interface BgResultEntry {
  blob: Blob;
  previewUrl: string;
  filename: string;
  provider: TfExecutionProvider;
  timeMs: number;
  width: number;
  height: number;
}

export function BackgroundRemoverView() {
  const [items, setItems] = React.useState<DecodedStudioImage[]>([]);
  const [activeIdx, setActiveIdx] = React.useState(0);
  const [results, setResults] = React.useState<Record<string, BgResultEntry>>({});
  const [modelId, setModelId] = React.useState<'Xenova/modnet' | 'onnx-community/BiRefNet_lite-ONNX'>(
    'Xenova/modnet'
  );
  const [bgMode, setBgMode] = React.useState<'transparent' | 'solid' | 'blur'>('transparent');
  const [solidHex, setSolidHex] = React.useState('#FFFFFF');
  const [outFormat, setOutFormat] = React.useState<'image/png' | 'image/webp'>('image/png');
  const [forceCpu, setForceCpu] = React.useState(false);

  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressMsg, setProgressMsg] = React.useState('');
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const itemsRef = React.useRef(items);
  const resultsRef = React.useRef(results);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  React.useEffect(() => {
    resultsRef.current = results;
  }, [results]);
  React.useEffect(() => {
    return () => {
      for (const it of itemsRef.current) URL.revokeObjectURL(it.originalUrl);
      for (const r of Object.values(resultsRef.current)) URL.revokeObjectURL(r.previewUrl);
    };
  }, []);

  const hexToRgb = (hex: string): [number, number, number] => {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return [255, 255, 255];
    return [
      Number.parseInt(clean.slice(0, 2), 16) || 255,
      Number.parseInt(clean.slice(2, 4), 16) || 255,
      Number.parseInt(clean.slice(4, 6), 16) || 255,
    ];
  };

  const handleFiles = async (files: File[]) => {
    setErrorMsg(null);
    const loaded: DecodedStudioImage[] = [];
    for (const f of files) {
      try {
        loaded.push(await decodeStudioImageFile(f));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : `Failed to load ${f.name}`);
      }
    }
    if (loaded.length > 0) setItems((prev) => [...prev, ...loaded]);
  };

  const handleRun = async () => {
    if (items.length === 0 || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setProgressPct(5);
    setProgressMsg('Preparing on-demand segmentation model...');

    try {
      const next: Record<string, BgResultEntry> = {};
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const key = `${it.filename}-${i}`;
        if (results[key]) URL.revokeObjectURL(results[key].previewUrl);

        const matte = await runAiBackgroundRemoval(
          it.rgba,
          it.width,
          it.height,
          {
            modelId,
            backgroundMode: bgMode,
            solidRgb: hexToRgb(solidHex),
            forceCpu,
          },
          (ev) => {
            setProgressPct(ev.progressPct);
            setProgressMsg(ev.message);
          }
        );

        const encoded = await encodeEnhancedImage({
          rgba: matte.rgba,
          width: matte.width,
          height: matte.height,
          format: outFormat,
          quality100: 94,
          preferLossless: outFormat === 'image/png',
        });
        const previewUrl = await rgbaToObjectUrl(matte.rgba, matte.width, matte.height);
        const base = it.filename.replace(/\.[^.]+$/, '');
        const ext = outFormat === 'image/webp' ? 'webp' : 'png';
        next[key] = {
          blob: encoded.blob,
          previewUrl,
          filename: `${base}_nobg.${ext}`,
          provider: matte.provider,
          timeMs: matte.inferenceTimeMs,
          width: matte.width,
          height: matte.height,
        };
      }
      setResults(next);
      setProgressPct(100);
      setProgressMsg('Background cutout ready');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Background removal failed. Check internet connection for initial Hugging Face model download.'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleDownloadZip = async () => {
    const entries = Object.values(results);
    if (entries.length === 0) return;
    const zip = new JSZip();
    entries.forEach((e) => zip.file(e.filename, e.blob));
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    triggerValidatedDownload(zipBlob, `lumamend_bg_removed_${entries.length}.zip`);
  };

  const handleReset = () => {
    for (const it of items) URL.revokeObjectURL(it.originalUrl);
    for (const r of Object.values(results)) URL.revokeObjectURL(r.previewUrl);
    setItems([]);
    setResults({});
    setActiveIdx(0);
    setErrorMsg(null);
    setProgressPct(0);
    setProgressMsg('');
  };

  const active = items[activeIdx];
  const activeKey = active ? `${active.filename}-${activeIdx}` : '';
  const activeRes = activeKey ? results[activeKey] : undefined;
  const profile = AI_MODEL_PROFILES.find((p) =>
    modelId === 'Xenova/modnet' ? p.id === 'xenova-modnet' : p.id === 'birefnet-lite'
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            AI Background Remover
          </h1>
          <p className="text-sm text-[#9999AA]">
            Isolate subjects locally in your browser with MODNet (Apache-2.0) or BiRefNet Lite (MIT) and export transparent PNG/WebP.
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
              Cancel
            </Button>
          ) : (
            items.length > 0 && (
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
            disabled={items.length === 0 || isBusy}
            onClick={handleRun}
            className="min-h-[44px]"
          >
            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eraser className="h-4 w-4" />}
            Remove Background ({items.length})
          </Button>
          {Object.keys(results).length > 1 && (
            <Button type="button" variant="secondary" onClick={handleDownloadZip} className="min-h-[44px]">
              <Archive className="h-4 w-4 text-[#8B5CF6]" />
              Download ZIP
            </Button>
          )}
        </div>
      </div>

      <Dropzone
        accept="image/*,.png,.jpg,.jpeg,.webp,.avif,.bmp,.tiff,.svg"
        multiple
        compact={items.length > 0}
        modeIcon="image"
        title="Drop portraits, products, or photos to remove background"
        subtitle="Model weights load on demand from Hugging Face Hub and stay cached locally; images never leave your device."
        formatsLabel="PNG · JPG · WEBP · AVIF · TIFF · BMP"
        error={errorMsg}
        onFilesSelected={(files) => void handleFiles(files)}
      />

      {active && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
            {items.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {items.map((it, idx) => (
                  <Button
                    key={`${it.filename}-${idx}`}
                    type="button"
                    size="sm"
                    variant={idx === activeIdx ? 'default' : 'outline'}
                    onClick={() => setActiveIdx(idx)}
                  >
                    {it.filename}
                  </Button>
                ))}
              </div>
            )}

            <BeforeAfterViewer
              beforeUrl={active.originalUrl}
              afterUrl={activeRes?.previewUrl ?? null}
              width={active.width}
              height={active.height}
              beforeLabel="Original"
              afterLabel={activeRes ? `Cutout (${activeRes.provider.toUpperCase()})` : 'Run AI Cutout'}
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

            {activeRes && (
              <Card>
                <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-emerald-300">
                      <CheckCircle2 className="h-4 w-4" />
                      {activeRes.filename}
                      <Badge variant={activeRes.provider === 'webgpu' ? 'blue' : 'secondary'}>
                        {activeRes.provider === 'webgpu' ? (
                          <Zap className="h-3 w-3" />
                        ) : (
                          <Cpu className="h-3 w-3" />
                        )}
                        {activeRes.provider === 'webgpu' ? 'GPU Accelerated' : 'CPU / WASM'}
                      </Badge>
                    </div>
                    <p className="font-mono text-[#9999AA]">
                      {activeRes.width}×{activeRes.height} · {formatBytes(activeRes.blob.size)} · {activeRes.timeMs} ms
                    </p>
                  </div>
                  <Button
                    type="button"
                    className="min-h-[44px]"
                    onClick={() => triggerValidatedDownload(activeRes.blob, activeRes.filename)}
                  >
                    <Download className="h-4 w-4" />
                    Download Cutout
                  </Button>
                </CardContent>
              </Card>
            )}
          </div>

          <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Model &amp; Background Settings</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                <div className="space-y-1.5">
                  <label className="block text-[11px] text-[#9999AA]">Segmentation Model</label>
                  <div className="grid gap-2">
                    <button
                      type="button"
                      onClick={() => setModelId('Xenova/modnet')}
                      className={`min-h-[44px] rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                        modelId === 'Xenova/modnet'
                          ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                          : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                      }`}
                    >
                      <span className="flex items-center justify-between font-semibold">
                        MODNet Fast (Recommended)
                        <Badge variant="success" className="text-[10px]">6.32 MB · Apache-2.0</Badge>
                      </span>
                      <span className="block text-[11px] opacity-80 mt-0.5">
                        Fast on-demand matting in browser; works smoothly on GPU &amp; CPU.
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setModelId('onnx-community/BiRefNet_lite-ONNX')}
                      className={`min-h-[44px] rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                        modelId === 'onnx-community/BiRefNet_lite-ONNX'
                          ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                          : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                      }`}
                    >
                      <span className="flex items-center justify-between font-semibold">
                        BiRefNet Lite (High Precision)
                        <Badge variant="secondary" className="text-[10px]">109 MB · MIT</Badge>
                      </span>
                      <span className="block text-[11px] opacity-80 mt-0.5">
                        Sharp edges on complex products &amp; fine hair; WebGPU recommended.
                      </span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] text-[#9999AA]">Replacement Background</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        ['transparent', 'Transparent'],
                        ['solid', 'Solid Color'],
                        ['blur', 'Blur BG'],
                      ] as const
                    ).map(([id, lbl]) => (
                      <Button
                        key={id}
                        type="button"
                        size="sm"
                        variant={bgMode === id ? 'secondary' : 'outline'}
                        onClick={() => setBgMode(id)}
                      >
                        {lbl}
                      </Button>
                    ))}
                  </div>
                </div>

                {bgMode === 'solid' && (
                  <div className="flex items-center justify-between rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2">
                    <span>Matte Color</span>
                    <input
                      type="color"
                      value={solidHex}
                      onChange={(e) => setSolidHex(e.target.value)}
                      className="h-8 w-12 cursor-pointer rounded bg-transparent"
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Export Format</label>
                    <select
                      value={outFormat}
                      onChange={(e) => setOutFormat(e.target.value as typeof outFormat)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                    >
                      <option value="image/png">PNG (Lossless Alpha)</option>
                      <option value="image/webp">WebP (Alpha)</option>
                    </select>
                  </div>
                  <label className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2 mt-5 cursor-pointer">
                    <span>Force CPU WASM</span>
                    <input
                      type="checkbox"
                      checked={forceCpu}
                      onChange={(e) => setForceCpu(e.target.checked)}
                      className="h-4 w-4 accent-[#8B5CF6]"
                    />
                  </label>
                </div>

                {profile && (
                  <div className="space-y-1 rounded-xl border border-[#292938] bg-[#0d0d14] p-3 text-[11px] text-[#9999AA]">
                    <p className="flex items-center gap-1.5 font-medium text-[#F8F8FC]">
                      <Info className="h-3.5 w-3.5 text-[#6D7CFF]" />
                      Model Card: {profile.name}
                    </p>
                    <p>Source: {profile.source} · Version: {profile.version}</p>
                    <p>License: {profile.license} · Size: {profile.downloadSize}</p>
                    <p>Hardware: {profile.supportedHardware}</p>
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
