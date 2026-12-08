import * as React from 'react';
import { Download, Eye, RotateCcw, ShieldCheck } from 'lucide-react';
import { inspectMediaIdentity, type DetectedFileIdentity } from '@/engine/formatMatrix';
import { decodeStudioImageFile, processStudioImage, type DecodedStudioImage } from '@/engine/imageStudioEngine';
import { inspectVideoStudioSource, type VideoStudioInspection } from '@/engine/videoStudioEngine';
import { inspectAudioSource, type AudioSourceInspection } from '@/engine/audioStudioEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function MetadataViewerView() {
  const [identity, setIdentity] = React.useState<DetectedFileIdentity | null>(null);
  const [decodedImg, setDecodedImg] = React.useState<DecodedStudioImage | null>(null);
  const [videoInfo, setVideoInfo] = React.useState<VideoStudioInspection | null>(null);
  const [audioInfo, setAudioInfo] = React.useState<AudioSourceInspection | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [stripping, setStripping] = React.useState(false);

  React.useEffect(() => {
    return () => {
      if (decodedImg?.originalUrl) URL.revokeObjectURL(decodedImg.originalUrl);
      if (videoInfo?.previewUrl) URL.revokeObjectURL(videoInfo.previewUrl);
    };
  }, [decodedImg?.originalUrl, videoInfo?.previewUrl]);

  const handleFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    if (decodedImg?.originalUrl) URL.revokeObjectURL(decodedImg.originalUrl);
    if (videoInfo?.previewUrl) URL.revokeObjectURL(videoInfo.previewUrl);
    setDecodedImg(null);
    setVideoInfo(null);
    setAudioInfo(null);

    try {
      const id = await inspectMediaIdentity(f);
      setIdentity(id);
      if (id.category === 'image' && id.canDecodeLocally) {
        setDecodedImg(await decodeStudioImageFile(f));
      } else if (id.category === 'video' && id.canDecodeLocally) {
        setVideoInfo(await inspectVideoStudioSource(f));
      } else if (id.category === 'audio' && id.canDecodeLocally) {
        setAudioInfo(await inspectAudioSource(f));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to inspect file metadata.');
    }
  };

  const handleExportPrivacyCleaned = async () => {
    if (!decodedImg || stripping) return;
    setStripping(true);
    try {
      const res = await processStudioImage(decodedImg, {
        targetFormat:
          decodedImg.detectedFormat === 'jpeg'
            ? 'image/jpeg'
            : decodedImg.detectedFormat === 'webp'
              ? 'image/webp'
              : 'image/png',
        quality: 96,
        preserveMetadata: false,
        filenameSuffix: '_no_exif',
      });
      triggerValidatedDownload(res.blob, res.outputFilename);
      URL.revokeObjectURL(res.previewUrl);
    } finally {
      setStripping(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            EXIF &amp; Media Metadata Viewer
          </h1>
          <p className="text-sm text-[#9999AA]">
            Inspect image EXIF/GPS/camera tags, video codec/HDR profiles, and audio streams, or strip metadata for privacy.
          </p>
        </div>
        {identity && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (decodedImg?.originalUrl) URL.revokeObjectURL(decodedImg.originalUrl);
              if (videoInfo?.previewUrl) URL.revokeObjectURL(videoInfo.previewUrl);
              setIdentity(null);
              setDecodedImg(null);
              setVideoInfo(null);
              setAudioInfo(null);
              setErrorMsg(null);
            }}
            className="min-h-[44px]"
          >
            <RotateCcw className="h-4 w-4" />
            Reset
          </Button>
        )}
      </div>

      <Dropzone
        accept="image/*,video/*,audio/*"
        multiple={false}
        compact={Boolean(identity)}
        title="Drop any image, video, or audio file to inspect metadata"
        subtitle="Reads headers strictly inside your browser without uploading files."
        formatsLabel="JPG · PNG · WEBP · TIFF · MP4 · MOV · WEBM · MKV · MP3 · WAV · FLAC"
        error={errorMsg}
        onFilesSelected={(files) => void handleFile(files)}
      />

      {identity && (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Eye className="h-4 w-4 text-[#8B5CF6]" />
                  {identity.formatLabel}
                </CardTitle>
                <CardDescription>{identity.mimeType}</CardDescription>
              </div>
              {decodedImg && (
                <Button
                  type="button"
                  size="sm"
                  disabled={stripping}
                  onClick={handleExportPrivacyCleaned}
                  className="min-h-[44px]"
                >
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  Download EXIF-Stripped Copy
                  <Download className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="grid gap-2 sm:grid-cols-2 text-xs">
            {decodedImg && (
              <>
                <MetaRow label="Dimensions" value={`${decodedImg.width} × ${decodedImg.height} px`} />
                <MetaRow label="File Size" value={formatBytes(decodedImg.file.size)} />
                <MetaRow label="Alpha Channel" value={decodedImg.hasAlpha ? 'Present' : 'Opaque'} />
                <MetaRow label="ICC Profile" value={decodedImg.rawColorMetadata.report.iccProfilePresent ? 'Embedded' : 'Standard sRGB'} />
                {decodedImg.exifFields.map((f) => (
                  <MetaRow key={f.key} label={f.label} value={f.value} />
                ))}
              </>
            )}

            {videoInfo && (
              <>
                <MetaRow label="Container" value={videoInfo.containerName} />
                <MetaRow label="Resolution" value={`${videoInfo.width} × ${videoInfo.height}`} />
                <MetaRow label="Frame Rate" value={`${videoInfo.fps} fps`} />
                <MetaRow label="Duration" value={`${videoInfo.durationSeconds} s`} />
                <MetaRow label="Video Codec" value={videoInfo.videoCodec ?? 'Unknown'} />
                <MetaRow label="Color Space" value={videoInfo.colorSpaceLabel} />
                <MetaRow
                  label="Audio Stream"
                  value={videoInfo.hasAudio ? `${videoInfo.audioCodec} · ${videoInfo.audioChannels}ch · ${videoInfo.audioSampleRate} Hz` : 'Silent'}
                />
              </>
            )}

            {audioInfo && (
              <>
                <MetaRow label="Container" value={audioInfo.sourceContainer} />
                <MetaRow label="Audio Codec" value={audioInfo.audioCodec ?? 'Unknown'} />
                <MetaRow label="Sample Rate" value={`${audioInfo.sampleRate} Hz`} />
                <MetaRow label="Channels" value={String(audioInfo.channels)} />
                <MetaRow label="Duration" value={`${audioInfo.durationSeconds} s`} />
                {audioInfo.tags.title && <MetaRow label="Title" value={audioInfo.tags.title} />}
                {audioInfo.tags.artist && <MetaRow label="Artist" value={audioInfo.tags.artist} />}
                {audioInfo.tags.album && <MetaRow label="Album" value={audioInfo.tags.album} />}
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2">
      <span className="text-[#9999AA]">{label}</span>
      <Badge variant="secondary" className="font-mono text-[11px]">
        {value}
      </Badge>
    </div>
  );
}
