import * as React from 'react';
import {
  Check,
  Copy,
  Download,
  FileText,
  Info,
  Loader2,
  RotateCcw,
  ScanText,
  Square,
} from 'lucide-react';
import { AI_MODEL_PROFILES } from '@/engine/modelLicenses';
import { runLocalOcr, type LocalOcrResult } from '@/engine/aiLabEngine';
import { decodeStudioImageFile } from '@/engine/imageStudioEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { triggerValidatedDownload } from '@/lib/utils';

const OCR_LANGUAGES = [
  { id: 'eng', label: 'English (eng)' },
  { id: 'spa', label: 'Spanish (spa)' },
  { id: 'fra', label: 'French (fra)' },
  { id: 'deu', label: 'German (deu)' },
  { id: 'ita', label: 'Italian (ita)' },
  { id: 'por', label: 'Portuguese (por)' },
];

export function OcrExtractorView() {
  const [file, setFile] = React.useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const [dims, setDims] = React.useState<string>('');
  const [language, setLanguage] = React.useState('eng');
  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [statusLabel, setStatusLabel] = React.useState('');
  const [ocrResult, setOcrResult] = React.useState<LocalOcrResult | null>(null);
  const [editedText, setEditedText] = React.useState('');
  const [copied, setCopied] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const abortCtrlRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    return () => {
      abortCtrlRef.current?.abort();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleReset = () => {
    abortCtrlRef.current?.abort();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(null);
    setPreviewUrl(null);
    setDims('');
    setOcrResult(null);
    setEditedText('');
    setErrorMsg(null);
    setProgressPct(0);
    setStatusLabel('');
  };

  const handleFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    setOcrResult(null);
    setEditedText('');
    if (previewUrl) URL.revokeObjectURL(previewUrl);

    try {
      const dec = await decodeStudioImageFile(f);
      setFile(f);
      setPreviewUrl(dec.originalUrl);
      setDims(`${dec.width}×${dec.height}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to decode image for OCR.');
    }
  };

  const handleRunOcr = async () => {
    if (!file || isBusy) return;
    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;
    setIsBusy(true);
    setErrorMsg(null);
    setProgressPct(5);
    setStatusLabel('Loading Tesseract LSTM OCR engine...');

    try {
      const res = await runLocalOcr(
        file,
        language,
        (pct, msg) => {
          setProgressPct(pct);
          setStatusLabel(msg);
        },
        ctrl.signal
      );
      setOcrResult(res);
      setEditedText(res.text);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'OCR engine failed. Check network access for initial language data download.'
      );
    } finally {
      abortCtrlRef.current = null;
      setIsBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!editedText) return;
    await navigator.clipboard.writeText(editedText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const profile = AI_MODEL_PROFILES.find((p) => p.id === 'tesseract-ocr');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            OCR Text Extraction
          </h1>
          <p className="text-sm text-[#9999AA]">
            Extract readable text locally from screenshots, scans, and photos via Tesseract.js WASM (Apache-2.0).
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {isBusy ? (
            <Button
              type="button"
              variant="destructive"
              onClick={() => abortCtrlRef.current?.abort()}
              className="min-h-[44px]"
            >
              <Square className="h-4 w-4" />
              Cancel
            </Button>
          ) : (
            file && (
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
            disabled={!file || isBusy}
            onClick={handleRunOcr}
            className="min-h-[44px]"
          >
            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanText className="h-4 w-4" />}
            Extract Text (OCR)
          </Button>
        </div>
      </div>

      <Dropzone
        accept="image/*,.png,.jpg,.jpeg,.webp,.bmp,.tiff"
        multiple={false}
        compact={Boolean(file)}
        modeIcon="image"
        title="Drop an image containing printed text or screenshots"
        subtitle="OCR runs strictly in your browser; traineddata caches locally after initial language load."
        formatsLabel="PNG · JPG · WEBP · TIFF · BMP"
        error={errorMsg}
        onFilesSelected={(files) => void handleFile(files)}
      />

      {file && previewUrl && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-1 lg:col-span-5 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base truncate">{file.name}</CardTitle>
                <CardDescription className="font-mono text-[11px]">{dims}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <img
                  src={previewUrl}
                  alt={file.name}
                  className="max-h-[420px] w-full rounded-xl border border-[#292938] bg-[#0a0a0f] object-contain"
                />

                <div className="space-y-1">
                  <label className="block text-[11px] text-[#9999AA]">OCR Language</label>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                  >
                    {OCR_LANGUAGES.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </div>

                {profile && (
                  <div className="space-y-1 rounded-xl border border-[#292938] bg-[#0d0d14] p-3 text-[11px] text-[#9999AA]">
                    <p className="flex items-center gap-1.5 font-medium text-[#F8F8FC]">
                      <Info className="h-3.5 w-3.5 text-[#6D7CFF]" />
                      {profile.name}
                    </p>
                    <p>License: {profile.license} · {profile.supportedHardware}</p>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="order-2 lg:col-span-7 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <FileText className="h-4 w-4 text-[#8B5CF6]" />
                      Extracted Text
                    </CardTitle>
                    {ocrResult && (
                      <CardDescription className="font-mono text-[11px]">
                        {ocrResult.wordCount} words · {ocrResult.confidence}% confidence · {ocrResult.processingTimeMs} ms
                      </CardDescription>
                    )}
                  </div>
                  {ocrResult && (
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" onClick={handleCopy}>
                        {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                        {copied ? 'Copied' : 'Copy'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          const blob = new Blob([editedText], { type: 'text/plain;charset=utf-8' });
                          triggerValidatedDownload(blob, `${file.name.replace(/\.[^.]+$/, '')}_ocr.txt`);
                        }}
                      >
                        <Download className="h-3.5 w-3.5 text-emerald-400" />
                        .TXT
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const blob = new Blob([JSON.stringify(ocrResult, null, 2)], {
                            type: 'application/json',
                          });
                          triggerValidatedDownload(blob, `${file.name.replace(/\.[^.]+$/, '')}_ocr.json`);
                        }}
                      >
                        <Download className="h-3.5 w-3.5" />
                        .JSON
                      </Button>
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {isBusy && (
                  <div className="space-y-1.5">
                    <div className="flex justify-between font-mono text-xs text-[#9999AA]">
                      <span>{statusLabel}</span>
                      <span>{progressPct}%</span>
                    </div>
                    <Progress value={progressPct} />
                  </div>
                )}

                <textarea
                  value={editedText}
                  onChange={(e) => setEditedText(e.target.value)}
                  placeholder="Click 'Extract Text (OCR)' above to transcribe text from your image..."
                  rows={14}
                  className="w-full rounded-xl border border-[#292938] bg-[#0e0e15] p-3 font-mono text-xs leading-relaxed text-[#F8F8FC] focus:border-[#8B5CF6] focus:outline-none"
                />

                {ocrResult && ocrResult.confidence > 0 && (
                  <div className="flex flex-wrap gap-2">
                    <Badge variant="success">{ocrResult.lineCount} lines detected</Badge>
                    <Badge variant="secondary">Language: {ocrResult.language}</Badge>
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
