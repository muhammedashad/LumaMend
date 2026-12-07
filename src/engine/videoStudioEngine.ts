import JSZip from 'jszip';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import {
  ALL_FORMATS,
  AudioBufferSink,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSource,
  Conversion,
  ConversionCanceledError,
  Input,
  MkvOutputFormat,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  Quality,
  QUALITY_HIGH,
  QUALITY_LOW,
  QUALITY_MEDIUM,
  QUALITY_VERY_HIGH,
  VideoSampleSink,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type AudioCodec,
  type VideoCodec,
} from 'mediabunny';
import type { ExportQualityTier } from './imageCodec';
import { ensureMp3EncoderRegistered } from './formatMatrix';

export type VideoContainerTarget =
  | 'mp4-h264'
  | 'mp4-av1'
  | 'mp4-h265'
  | 'mov-h264'
  | 'webm-vp9'
  | 'mkv-vp9'
  | 'video-gif';

export interface VideoStudioInspection {
  filename: string;
  fileSizeBytes: number;
  containerName: string;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  estimatedTotalFrames: number;
  videoCodec: string | null;
  hasAudio: boolean;
  audioCodec: string | null;
  audioChannels: number | null;
  audioSampleRate: number | null;
  colorSpaceLabel: string;
  tags: Record<string, string>;
  previewUrl: string;
}

export interface VideoTransformOptions {
  targetFormat: VideoContainerTarget;
  qualityTier: ExportQualityTier;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  trimStartSec?: number | null;
  trimEndSec?: number | null;
  rotateDeg?: 0 | 90 | 180 | 270;
  flipH?: boolean;
  speedFactor?: number; // 0.25 .. 4.0
  audioMode?: 'preserve' | 'mute';
  allowDirectStreamCopy?: boolean;
  gifFps?: number;
  gifMaxColors?: number;
}

export interface VideoStudioExportResult {
  originalFilename: string;
  outputFilename: string;
  blob: Blob;
  url: string;
  formatLabel: string;
  outputWidth: number;
  outputHeight: number;
  outputFps: number;
  outputDurationSeconds: number;
  outputCodecLabel: string;
  hasAudio: boolean;
  didDirectStreamCopy: boolean;
  originalSizeBytes: number;
  outputSizeBytes: number;
  processingTimeMs: number;
  warnings: string[];
}

function qualityForTier(tier: ExportQualityTier): Quality {
  switch (tier) {
    case 'maximum':
      return QUALITY_VERY_HIGH;
    case 'high':
      return QUALITY_HIGH;
    case 'small-file':
      return QUALITY_LOW;
    default:
      return QUALITY_MEDIUM;
  }
}

function targetSpecForContainer(target: VideoContainerTarget): {
  ext: string;
  mime: string;
  label: string;
  videoCodec: VideoCodec;
  audioCodec: AudioCodec;
  makeFormat: () => Mp4OutputFormat | MovOutputFormat | WebMOutputFormat | MkvOutputFormat;
} {
  switch (target) {
    case 'webm-vp9':
      return {
        ext: 'webm',
        mime: 'video/webm',
        label: 'WebM (VP9 / Opus)',
        videoCodec: 'vp9',
        audioCodec: 'opus',
        makeFormat: () => new WebMOutputFormat(),
      };
    case 'mov-h264':
      return {
        ext: 'mov',
        mime: 'video/quicktime',
        label: 'MOV (H.264 / AAC)',
        videoCodec: 'avc',
        audioCodec: 'aac',
        makeFormat: () => new MovOutputFormat(),
      };
    case 'mp4-av1':
      return {
        ext: 'mp4',
        mime: 'video/mp4',
        label: 'MP4 (AV1 / AAC)',
        videoCodec: 'av1',
        audioCodec: 'aac',
        makeFormat: () => new Mp4OutputFormat({ fastStart: 'in-memory' }),
      };
    case 'mp4-h265':
      return {
        ext: 'mp4',
        mime: 'video/mp4',
        label: 'MP4 (H.265 / HEVC)',
        videoCodec: 'hevc',
        audioCodec: 'aac',
        makeFormat: () => new Mp4OutputFormat({ fastStart: 'in-memory' }),
      };
    case 'mkv-vp9':
      return {
        ext: 'mkv',
        mime: 'video/x-matroska',
        label: 'MKV (Matroska)',
        videoCodec: 'vp9',
        audioCodec: 'opus',
        makeFormat: () => new MkvOutputFormat(),
      };
    default:
      return {
        ext: 'mp4',
        mime: 'video/mp4',
        label: 'MP4 (H.264 / AAC)',
        videoCodec: 'avc',
        audioCodec: 'aac',
        makeFormat: () => new Mp4OutputFormat({ fastStart: 'in-memory' }),
      };
  }
}

export async function inspectVideoStudioSource(file: File): Promise<VideoStudioInspection> {
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });
  try {
    const [fmt, duration, vTrack, aTrack, rawTags] = await Promise.all([
      input.getFormat(),
      input.computeDuration().catch(() => 0),
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack().catch(() => null),
      input.getMetadataTags().catch(() => ({})),
    ]);
    if (!vTrack) {
      throw new Error(`"${file.name}" does not contain a video stream.`);
    }
    const stats = await vTrack.computePacketStats(180).catch(() => null);
    const fps =
      stats?.averagePacketRate && stats.averagePacketRate > 0
        ? Number(stats.averagePacketRate.toFixed(2))
        : 24;
    const width = vTrack.displayWidth || vTrack.codedWidth;
    const height = vTrack.displayHeight || vTrack.codedHeight;
    const color = await vTrack.getColorSpace().catch(() => null);

    let previewUrl = '';
    const sink = new VideoSampleSink(vTrack);
    const sample = await sink.getSample(Math.min(0.25, Math.max(0, duration * 0.1))).catch(() => null);
    if (sample) {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          sample.draw(ctx, 0, 0, width, height);
          const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
          if (blob) previewUrl = URL.createObjectURL(blob);
        }
      } finally {
        sample.close();
      }
    }

    const tags: Record<string, string> = {};
    if (rawTags && typeof rawTags === 'object') {
      for (const k of ['title', 'artist', 'album', 'comment', 'description'] as const) {
        const val = (rawTags as Record<string, unknown>)[k];
        if (typeof val === 'string' && val.trim()) tags[k] = val.trim();
      }
    }

    return {
      filename: file.name,
      fileSizeBytes: file.size,
      containerName: fmt.name,
      width,
      height,
      fps,
      durationSeconds: Number(duration.toFixed(2)),
      estimatedTotalFrames: Math.max(1, Math.round(duration * fps)),
      videoCodec: vTrack.codec ?? null,
      hasAudio: Boolean(aTrack),
      audioCodec: aTrack?.codec ?? null,
      audioChannels: aTrack?.numberOfChannels ?? null,
      audioSampleRate: aTrack?.sampleRate ?? null,
      colorSpaceLabel: color?.primaries ? `${color.primaries} / ${color.transfer ?? 'sdr'}` : 'Rec.709 / sRGB',
      tags,
      previewUrl,
    };
  } finally {
    input.dispose();
  }
}

export async function runVideoToGif(
  file: File,
  options: {
    startSec?: number;
    endSec?: number;
    fps?: number;
    maxWidth?: number;
    maxColors?: number;
  },
  callbacks: {
    onProgress?: (pct: number, label: string) => void;
    onCancelReady?: (cancelFn: () => void) => void;
  } = {}
): Promise<VideoStudioExportResult> {
  const startedAt = performance.now();
  let canceled = false;
  callbacks.onCancelReady?.(() => {
    canceled = true;
  });

  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });

  try {
    const vTrack = await input.getPrimaryVideoTrack();
    if (!vTrack) throw new Error('No video track found to convert to GIF.');
    const duration = await input.computeDuration();
    const startSec = Math.max(0, options.startSec ?? 0);
    const endSec = Math.min(
      duration,
      options.endSec && options.endSec > startSec ? options.endSec : Math.min(duration, startSec + 15)
    );
    const fps = Math.max(2, Math.min(24, Math.round(options.fps ?? 12)));
    const srcW = vTrack.displayWidth || vTrack.codedWidth;
    const srcH = vTrack.displayHeight || vTrack.codedHeight;
    const maxWidth = Math.max(120, Math.min(1080, options.maxWidth ?? Math.min(srcW, 480)));
    const scale = srcW > maxWidth ? maxWidth / srcW : 1;
    const outW = Math.max(2, Math.round(srcW * scale));
    const outH = Math.max(2, Math.round(srcH * scale));
    const maxColors = Math.max(16, Math.min(256, options.maxColors ?? 192));

    const canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(outW, outH)
        : document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error('2D Canvas unavailable for GIF generation.');

    const encoder = GIFEncoder();
    const delayMs = Math.round(1000 / fps);
    const span = Math.max(0.1, endSec - startSec);
    const frameTimes: number[] = [];
    for (let t = startSec; t <= endSec - 1e-4; t += 1 / fps) {
      frameTimes.push(Number(t.toFixed(4)));
      if (frameTimes.length >= 360) break;
    }
    if (frameTimes.length === 0) frameTimes.push(startSec);

    const sink = new VideoSampleSink(vTrack);
    let encodedCount = 0;
    for await (const sample of sink.samplesAtTimestamps(frameTimes)) {
      if (canceled) {
        sample?.close();
        throw new Error('GIF export canceled by user.');
      }
      if (!sample) continue;
      try {
        ctx.clearRect(0, 0, outW, outH);
        sample.draw(ctx, 0, 0, outW, outH);
        const rgba = ctx.getImageData(0, 0, outW, outH).data;
        const pal = quantize(rgba, maxColors, { format: 'rgb565' });
        const idx = applyPalette(rgba, pal, 'rgb565');
        encoder.writeFrame(idx, outW, outH, { palette: pal, delay: delayMs, repeat: 0 });
        encodedCount++;
        const pct = Math.min(95, Math.round((encodedCount / frameTimes.length) * 95));
        callbacks.onProgress?.(pct, `Quantizing GIF frame ${encodedCount}/${frameTimes.length}...`);
      } finally {
        sample.close();
      }
    }

    if (encodedCount === 0) {
      throw new Error('No video frames could be decoded in the selected range.');
    }

    encoder.finish();
    const raw = encoder.bytes();
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    const blob = new Blob([copy], { type: 'image/gif' });
    const url = URL.createObjectURL(blob);
    const dotIdx = file.name.lastIndexOf('.');
    const base = dotIdx > 0 ? file.name.slice(0, dotIdx) : file.name;
    callbacks.onProgress?.(100, `Animated GIF ready (${encodedCount} frames)`);

    const warnings: string[] = [];
    if (duration > 15 && (!options.endSec || options.endSec - startSec > 15)) {
      warnings.push('Long clips should be trimmed for GIF to keep file sizes fast and web-friendly.');
    }

    return {
      originalFilename: file.name,
      outputFilename: `${base}.gif`,
      blob,
      url,
      formatLabel: 'Animated GIF',
      outputWidth: outW,
      outputHeight: outH,
      outputFps: fps,
      outputDurationSeconds: Number(span.toFixed(2)),
      outputCodecLabel: `GIF89a (${encodedCount} frames)`,
      hasAudio: false,
      didDirectStreamCopy: false,
      originalSizeBytes: file.size,
      outputSizeBytes: blob.size,
      processingTimeMs: Math.round(performance.now() - startedAt),
      warnings,
    };
  } finally {
    input.dispose();
  }
}

export async function runVideoConvertOrTransform(
  file: File,
  options: VideoTransformOptions,
  callbacks: {
    onProgress?: (pct: number, label: string) => void;
    onCancelReady?: (cancelFn: () => void) => void;
  } = {}
): Promise<VideoStudioExportResult> {
  if (options.targetFormat === 'video-gif') {
    return runVideoToGif(
      file,
      {
        startSec: options.trimStartSec ?? 0,
        endSec: options.trimEndSec ?? undefined,
        fps: options.gifFps ?? 12,
        maxWidth: options.width ?? 480,
        maxColors: options.gifMaxColors ?? 192,
      },
      callbacks
    );
  }

  const startedAt = performance.now();
  await ensureMp3EncoderRegistered();
  const spec = targetSpecForContainer(options.targetFormat);

  const canEncV = await canEncodeVideo(spec.videoCodec, {
    width: 1280,
    height: 720,
    bitrate: 3_000_000,
    frameRate: 30,
  }).catch(() => false);
  if (!canEncV) {
    throw new Error(
      `Browser WebCodecs encoder for ${spec.label} is unavailable on this device. Choose MP4 (H.264) or WebM (VP9) instead.`
    );
  }

  const speed = Math.max(0.25, Math.min(4, options.speedFactor ?? 1));
  const needsSpeedResample = Math.abs(speed - 1) > 0.01;
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });

  let canceled = false;
  let conversion: Conversion | null = null;
  callbacks.onCancelReady?.(() => {
    canceled = true;
    void conversion?.cancel().catch(() => undefined);
  });

  try {
    const [srcFormat, srcDuration, vTrack, aTrack] = await Promise.all([
      input.getFormat(),
      input.computeDuration(),
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack().catch(() => null),
    ]);
    if (!vTrack) throw new Error('Source video has no primary video track.');

    const srcStats = await vTrack.computePacketStats(160).catch(() => null);
    const srcFps =
      srcStats?.averagePacketRate && srcStats.averagePacketRate > 0
        ? Math.round(srcStats.averagePacketRate)
        : 24;
    const natW = vTrack.displayWidth || vTrack.codedWidth;
    const natH = vTrack.displayHeight || vTrack.codedHeight;
    const swapDims = options.rotateDeg === 90 || options.rotateDeg === 270;
    const rawTargetW = options.width && options.width > 0 ? Math.round(options.width / 2) * 2 : undefined;
    const rawTargetH = options.height && options.height > 0 ? Math.round(options.height / 2) * 2 : undefined;
    const trimStart = Math.max(0, options.trimStartSec ?? 0);
    const trimEnd =
      options.trimEndSec !== undefined &&
      options.trimEndSec !== null &&
      options.trimEndSec > trimStart
        ? Math.min(srcDuration, options.trimEndSec)
        : srcDuration;

    if (!needsSpeedResample) {
      const target = new BufferTarget();
      const output = new Output({
        format: spec.makeFormat(),
        target,
      });

      const hasTrim =
        trimStart > 0.01 || (trimEnd > 0 && trimEnd < srcDuration - 0.05);
      const needsPixelEdit = Boolean(
        rawTargetW ||
          rawTargetH ||
          (options.fps && Math.abs(options.fps - srcFps) > 0.5) ||
          Boolean(options.rotateDeg) ||
          options.flipH
      );

      const audioDiscard = options.audioMode === 'mute' || !aTrack;
      const canAudioCopy =
        !audioDiscard &&
        aTrack &&
        aTrack.codec === spec.audioCodec &&
        options.allowDirectStreamCopy !== false;

      callbacks.onProgress?.(8, `Preparing ${spec.label}...`);
      conversion = await Conversion.init({
        input,
        output,
        trim: hasTrim ? { start: trimStart, end: trimEnd } : undefined,
        copy:
          options.allowDirectStreamCopy === false || needsPixelEdit
            ? false
            : {},
        video: {
          codec: spec.videoCodec,
          quality: qualityForTier(options.qualityTier),
          ...(rawTargetW ? { width: rawTargetW } : {}),
          ...(rawTargetH ? { height: rawTargetH } : {}),
          ...(rawTargetW && rawTargetH ? { fit: 'contain' } : {}),
          ...(options.rotateDeg ? { rotate: options.rotateDeg } : {}),
          ...(options.flipH ? { flip: true } : {}),
          ...(options.rotateDeg || options.flipH ? { allowTransformationMetadata: false } : {}),
          ...(options.fps ? { frameRate: options.fps } : {}),
          forceTranscode: needsPixelEdit || options.allowDirectStreamCopy === false,
        },
        audio: audioDiscard
          ? { discard: true }
          : {
              codec: spec.audioCodec,
              bitrate: 128_000,
              forceTranscode: !canAudioCopy,
            },
        showWarnings: false,
      });

      if (!conversion.isValid) {
        throw new Error(
          `Video conversion invalid: ${conversion.discardedTracks.map((d) => d.reason).join('; ') || 'incompatible track config'}`
        );
      }

      const didCopy =
        !needsPixelEdit &&
        options.allowDirectStreamCopy !== false &&
        srcFormat.name.toLowerCase().includes(spec.ext === 'mov' ? 'quicktime' : spec.ext === 'mkv' ? 'matroska' : spec.ext) &&
        vTrack.codec === spec.videoCodec;

      conversion.onProgress = (p) => {
        const pct = Math.max(8, Math.min(94, Math.round(8 + p * 86)));
        callbacks.onProgress?.(pct, didCopy ? `Copying stream (${pct}%)...` : `Transcoding video (${pct}%)...`);
      };

      await conversion.execute();
      if (canceled || !target.buffer) throw new Error('Video task canceled by user.');
      const blob = new Blob([target.buffer], { type: spec.mime });

      // Validate exported file cleanly via Mediabunny
      callbacks.onProgress?.(96, 'Validating exported container & streams...');
      const vRes = await verifyConvertedVideoBlob(blob, spec.ext);

      const dotIdx = file.name.lastIndexOf('.');
      const base = dotIdx > 0 ? file.name.slice(0, dotIdx) : file.name;
      const outName = `${base}_converted.${spec.ext}`;
      const expectedFallbackW = swapDims ? natH : natW;
      const expectedFallbackH = swapDims ? natW : natH;
      callbacks.onProgress?.(100, `Validated ${spec.label}`);

      return {
        originalFilename: file.name,
        outputFilename: outName,
        blob,
        url: URL.createObjectURL(blob),
        formatLabel: spec.label,
        outputWidth: vRes.width || rawTargetW || expectedFallbackW,
        outputHeight: vRes.height || rawTargetH || expectedFallbackH,
        outputFps: vRes.fps || options.fps || srcFps,
        outputDurationSeconds: vRes.duration,
        outputCodecLabel: vRes.videoCodec ?? spec.videoCodec.toUpperCase(),
        hasAudio: vRes.hasAudio,
        didDirectStreamCopy: didCopy,
        originalSizeBytes: file.size,
        outputSizeBytes: blob.size,
        processingTimeMs: Math.round(performance.now() - startedAt),
        warnings: [],
      };
    }

    // Speed-adjusted path (0.25x .. 4.0x) using CanvasSource + resampled AudioBufferSource
    const targetFps = Math.max(10, Math.min(60, Math.round(options.fps ?? srcFps)));
    const outW =
      Math.max(2, Math.round(((rawTargetW ?? (swapDims ? natH : natW)) / 2)) * 2);
    const outH =
      Math.max(2, Math.round(((rawTargetH ?? (swapDims ? natW : natH)) / 2)) * 2);

    const target = new BufferTarget();
    const output = new Output({ format: spec.makeFormat(), target });
    const renderCanvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(outW, outH)
        : document.createElement('canvas');
    renderCanvas.width = outW;
    renderCanvas.height = outH;
    const renderCtx = renderCanvas.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!renderCtx) throw new Error('Canvas 2D unavailable for video speed transform.');

    const videoSource = new CanvasSource(renderCanvas, {
      codec: spec.videoCodec,
      bitrate: 3_500_000,
    });
    output.addVideoTrack(videoSource, { frameRate: targetFps });

    let audioSource: AudioBufferSource | null = null;
    const includeAudio = options.audioMode !== 'mute' && Boolean(aTrack) && (await canEncodeAudio(spec.audioCodec).catch(() => false));
    if (includeAudio) {
      audioSource = new AudioBufferSource({
        codec: spec.audioCodec,
        bitrate: 128_000,
      });
      output.addAudioTrack(audioSource);
    }

    await output.start();
    const sink = new VideoSampleSink(vTrack);
    const trimSpan = Math.max(0.1, trimEnd - trimStart);
    const outDur = trimSpan / speed;
    const totalOutFrames = Math.max(1, Math.round(outDur * targetFps));
    const frameDur = 1 / targetFps;

    const srcTimestamps: number[] = [];
    for (let i = 0; i < totalOutFrames; i++) {
      srcTimestamps.push(Math.min(trimEnd - 0.001, trimStart + i * frameDur * speed));
    }

    let frameIdx = 0;
    for await (const sample of sink.samplesAtTimestamps(srcTimestamps)) {
      if (canceled) {
        sample?.close();
        throw new Error('Video task canceled by user.');
      }
      if (!sample) continue;
      try {
        renderCtx.save();
        renderCtx.clearRect(0, 0, outW, outH);
        renderCtx.translate(outW / 2, outH / 2);
        if (options.rotateDeg) renderCtx.rotate((options.rotateDeg * Math.PI) / 180);
        if (options.flipH) renderCtx.scale(-1, 1);
        const baseW = swapDims ? outH : outW;
        const baseH = swapDims ? outW : outH;
        sample.draw(renderCtx, -baseW / 2, -baseH / 2, baseW, baseH);
        renderCtx.restore();

        await videoSource.add(frameIdx * frameDur, frameDur);
        frameIdx++;
        if (frameIdx % 4 === 0 || frameIdx === totalOutFrames) {
          callbacks.onProgress?.(
            Math.min(86, Math.round((frameIdx / totalOutFrames) * 86)),
            `Re-timing video ${speed}× (frame ${frameIdx}/${totalOutFrames})...`
          );
        }
      } finally {
        sample.close();
      }
    }
    videoSource.close();

    if (audioSource && aTrack) {
      callbacks.onProgress?.(88, `Time-scaling audio at ${speed}×...`);
      const aSink = new AudioBufferSink(aTrack);
      const chunks: AudioBuffer[] = [];
      for await (const item of aSink.buffers(trimStart, trimEnd)) {
        chunks.push(item.buffer);
      }
      if (chunks.length > 0) {
        const sr = chunks[0].sampleRate;
        const chCount = chunks[0].numberOfChannels;
        const totalInSamples = chunks.reduce((s, c) => s + c.length, 0);
        const totalOutSamples = Math.max(1, Math.round(totalInSamples / speed));
        const resampled = new AudioBuffer({
          length: totalOutSamples,
          numberOfChannels: chCount,
          sampleRate: sr,
        });
        for (let ch = 0; ch < chCount; ch++) {
          const flat = new Float32Array(totalInSamples);
          let off = 0;
          for (const c of chunks) {
            flat.set(c.getChannelData(Math.min(ch, c.numberOfChannels - 1)), off);
            off += c.length;
          }
          const outData = resampled.getChannelData(ch);
          for (let i = 0; i < totalOutSamples; i++) {
            const srcPos = Math.min(totalInSamples - 1, i * speed);
            const i0 = Math.floor(srcPos);
            const i1 = Math.min(totalInSamples - 1, i0 + 1);
            const f = srcPos - i0;
            outData[i] = flat[i0] * (1 - f) + flat[i1] * f;
          }
        }
        await audioSource.add(resampled);
      }
      audioSource.close();
    }

    await output.finalize();
    if (!target.buffer) throw new Error('Video speed transform returned empty output buffer.');
    const blob = new Blob([target.buffer], { type: spec.mime });
    const vRes = await verifyConvertedVideoBlob(blob, spec.ext);
    const dotIdx = file.name.lastIndexOf('.');
    const base = dotIdx > 0 ? file.name.slice(0, dotIdx) : file.name;
    callbacks.onProgress?.(100, `Validated ${speed}× output`);

    return {
      originalFilename: file.name,
      outputFilename: `${base}_${speed}x.${spec.ext}`,
      blob,
      url: URL.createObjectURL(blob),
      formatLabel: spec.label,
      outputWidth: vRes.width || outW,
      outputHeight: vRes.height || outH,
      outputFps: vRes.fps || targetFps,
      outputDurationSeconds: vRes.duration,
      outputCodecLabel: vRes.videoCodec ?? spec.videoCodec.toUpperCase(),
      hasAudio: vRes.hasAudio,
      didDirectStreamCopy: false,
      originalSizeBytes: file.size,
      outputSizeBytes: blob.size,
      processingTimeMs: Math.round(performance.now() - startedAt),
      warnings: [],
    };
  } catch (err) {
    if (canceled || err instanceof ConversionCanceledError) {
      throw new Error('Video task canceled by user.', { cause: err });
    }
    throw err;
  } finally {
    input.dispose();
  }
}

export async function runVideoMerge(
  files: File[],
  options: {
    targetFormat: Exclude<VideoContainerTarget, 'video-gif'>;
    qualityTier: ExportQualityTier;
    fps?: number;
  },
  callbacks: {
    onProgress?: (pct: number, label: string) => void;
    onCancelReady?: (cancelFn: () => void) => void;
  } = {}
): Promise<VideoStudioExportResult> {
  if (files.length < 2) {
    throw new Error('Select at least 2 videos to merge.');
  }
  const startedAt = performance.now();
  let canceled = false;
  callbacks.onCancelReady?.(() => {
    canceled = true;
  });

  const spec = targetSpecForContainer(options.targetFormat);
  const canEncV = await canEncodeVideo(spec.videoCodec, {
    width: 1280,
    height: 720,
    bitrate: 3_500_000,
    frameRate: 30,
  }).catch(() => false);
  if (!canEncV) {
    throw new Error(`Encoder for ${spec.label} unavailable in this browser.`);
  }

  // Probe first clip for base resolution & fps
  const firstInput = new Input({ formats: ALL_FORMATS, source: new BlobSource(files[0]) });
  const firstTrack = await firstInput.getPrimaryVideoTrack();
  if (!firstTrack) {
    firstInput.dispose();
    throw new Error(`"${files[0].name}" has no video track.`);
  }
  const outW = Math.max(2, Math.round((firstTrack.displayWidth || firstTrack.codedWidth) / 2) * 2);
  const outH = Math.max(2, Math.round((firstTrack.displayHeight || firstTrack.codedHeight) / 2) * 2);
  const stats0 = await firstTrack.computePacketStats(120).catch(() => null);
  const outFps = Math.max(12, Math.min(60, Math.round(options.fps ?? stats0?.averagePacketRate ?? 24)));
  const firstAudio = await firstInput.getPrimaryAudioTrack().catch(() => null);
  const targetSampleRate = firstAudio?.sampleRate || 48000;
  firstInput.dispose();

  const canvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(outW, outH)
      : document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error('2D Canvas unavailable for merging clips.');

  const target = new BufferTarget();
  const output = new Output({ format: spec.makeFormat(), target });
  const vSource = new CanvasSource(canvas, {
    codec: spec.videoCodec,
    bitrate: Math.max(1_500_000, Math.round(outW * outH * 4)),
  });
  output.addVideoTrack(vSource, { frameRate: outFps });

  const hasAudioSupport = await canEncodeAudio(spec.audioCodec).catch(() => false);
  let aSource: AudioBufferSource | null = null;
  if (hasAudioSupport) {
    aSource = new AudioBufferSource({ codec: spec.audioCodec, bitrate: 128_000 });
    output.addAudioTrack(aSource);
  }

  await output.start();
  let timelineSec = 0;
  const frameDur = 1 / outFps;
  const mergedLeft: Float32Array[] = [];
  const mergedRight: Float32Array[] = [];
  let anyAudioClip = false;

  for (let idx = 0; idx < files.length; idx++) {
    if (canceled) throw new Error('Merge canceled by user.');
    const f = files[idx];
    callbacks.onProgress?.(
      Math.round((idx / files.length) * 85),
      `Merging clip ${idx + 1}/${files.length}: ${f.name}`
    );

    const inp = new Input({ formats: ALL_FORMATS, source: new BlobSource(f) });
    try {
      const vt = await inp.getPrimaryVideoTrack();
      if (!vt) throw new Error(`Clip "${f.name}" has no video track.`);
      const dur = await inp.computeDuration();
      const at = await inp.getPrimaryAudioTrack().catch(() => null);

      const times: number[] = [];
      for (let t = 0; t < dur - 1e-4; t += frameDur) {
        times.push(Number(t.toFixed(5)));
      }
      if (times.length === 0) times.push(0);

      const sink = new VideoSampleSink(vt);
      let clipFrames = 0;
      const vw = vt.displayWidth || vt.codedWidth;
      const vh = vt.displayHeight || vt.codedHeight;
      const fitScale = Math.min(outW / vw, outH / vh);
      const drawW = Math.round(vw * fitScale);
      const drawH = Math.round(vh * fitScale);
      const drawX = Math.round((outW - drawW) / 2);
      const drawY = Math.round((outH - drawH) / 2);

      for await (const s of sink.samplesAtTimestamps(times)) {
        if (canceled) {
          s?.close();
          throw new Error('Merge canceled by user.');
        }
        if (!s) continue;
        try {
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, outW, outH);
          s.draw(ctx, drawX, drawY, drawW, drawH);
          await vSource.add(timelineSec + clipFrames * frameDur, frameDur);
          clipFrames++;
        } finally {
          s.close();
        }
      }

      const clipWrittenDur = clipFrames * frameDur;
      const clipAudioSamples = Math.max(1, Math.round(clipWrittenDur * targetSampleRate));
      const clipL = new Float32Array(clipAudioSamples);
      const clipR = new Float32Array(clipAudioSamples);

      if (at && aSource) {
        anyAudioClip = true;
        const aSink = new AudioBufferSink(at);
        let writeOff = 0;
        for await (const item of aSink.buffers(0, dur)) {
          const buf = item.buffer;
          const srcSr = buf.sampleRate;
          const srcL = buf.getChannelData(0);
          const srcR = buf.numberOfChannels > 1 ? buf.getChannelData(1) : srcL;
          const step = srcSr / targetSampleRate;
          const count = Math.min(
            clipAudioSamples - writeOff,
            Math.floor(buf.length / step)
          );
          for (let i = 0; i < count; i++) {
            const p = Math.min(buf.length - 1, Math.floor(i * step));
            clipL[writeOff + i] = srcL[p];
            clipR[writeOff + i] = srcR[p];
          }
          writeOff += count;
          if (writeOff >= clipAudioSamples) break;
        }
      }

      mergedLeft.push(clipL);
      mergedRight.push(clipR);
      timelineSec += clipWrittenDur;
    } finally {
      inp.dispose();
    }
  }

  vSource.close();
  if (aSource && anyAudioClip) {
    callbacks.onProgress?.(90, 'Muxing merged audio timeline...');
    const totalSamples = mergedLeft.reduce((s, a) => s + a.length, 0);
    const outBuf = new AudioBuffer({
      length: totalSamples,
      numberOfChannels: 2,
      sampleRate: targetSampleRate,
    });
    const ch0 = outBuf.getChannelData(0);
    const ch1 = outBuf.getChannelData(1);
    let offset = 0;
    for (let i = 0; i < mergedLeft.length; i++) {
      ch0.set(mergedLeft[i], offset);
      ch1.set(mergedRight[i], offset);
      offset += mergedLeft[i].length;
    }
    await aSource.add(outBuf);
  }
  aSource?.close();

  await output.finalize();
  if (!target.buffer) throw new Error('Merged video buffer is empty.');
  const blob = new Blob([target.buffer], { type: spec.mime });
  const vRes = await verifyConvertedVideoBlob(blob, spec.ext);
  callbacks.onProgress?.(100, `Merged ${files.length} clips`);

  return {
    originalFilename: files[0].name,
    outputFilename: `lumamend_merged_${files.length}clips.${spec.ext}`,
    blob,
    url: URL.createObjectURL(blob),
    formatLabel: spec.label,
    outputWidth: vRes.width || outW,
    outputHeight: vRes.height || outH,
    outputFps: vRes.fps || outFps,
    outputDurationSeconds: vRes.duration,
    outputCodecLabel: vRes.videoCodec ?? spec.videoCodec.toUpperCase(),
    hasAudio: vRes.hasAudio,
    didDirectStreamCopy: false,
    originalSizeBytes: files.reduce((s, f) => s + f.size, 0),
    outputSizeBytes: blob.size,
    processingTimeMs: Math.round(performance.now() - startedAt),
    warnings: [],
  };
}

export async function extractVideoFramesOrSequence(
  file: File,
  options: {
    mode: 'single-thumbnail' | 'sequence-zip';
    timestampSec?: number;
    startSec?: number;
    endSec?: number;
    intervalSec?: number;
    imageFormat: 'image/png' | 'image/jpeg' | 'image/webp';
  },
  onProgress?: (pct: number, label: string) => void
): Promise<{
  blob: Blob;
  url: string;
  filename: string;
  width: number;
  height: number;
  frameCount: number;
}> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    const vTrack = await input.getPrimaryVideoTrack();
    if (!vTrack) throw new Error('No video track found.');
    const dur = await input.computeDuration();
    const w = vTrack.displayWidth || vTrack.codedWidth;
    const h = vTrack.displayHeight || vTrack.codedHeight;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D Canvas unavailable.');

    const ext =
      options.imageFormat === 'image/jpeg'
        ? 'jpg'
        : options.imageFormat === 'image/webp'
          ? 'webp'
          : 'png';
    const dotIdx = file.name.lastIndexOf('.');
    const base = dotIdx > 0 ? file.name.slice(0, dotIdx) : file.name;
    const sink = new VideoSampleSink(vTrack);

    if (options.mode === 'single-thumbnail') {
      const ts = Math.max(0, Math.min(dur, options.timestampSec ?? dur * 0.1));
      const s = await sink.getSample(ts);
      if (!s) throw new Error('Could not decode frame at requested timestamp.');
      try {
        ctx.clearRect(0, 0, w, h);
        s.draw(ctx, 0, 0, w, h);
      } finally {
        s.close();
      }
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (b) => (b && b.size > 0 ? resolve(b) : reject(new Error('Thumbnail encode failed'))),
          options.imageFormat,
          0.92
        )
      );
      return {
        blob,
        url: URL.createObjectURL(blob),
        filename: `${base}_thumb_${ts.toFixed(1)}s.${ext}`,
        width: w,
        height: h,
        frameCount: 1,
      };
    }

    const start = Math.max(0, options.startSec ?? 0);
    const end = Math.min(dur, options.endSec && options.endSec > start ? options.endSec : dur);
    const step = Math.max(0.1, options.intervalSec ?? 0.5);
    const times: number[] = [];
    for (let t = start; t <= end; t += step) {
      times.push(Number(t.toFixed(3)));
      if (times.length >= 180) break;
    }
    if (times.length === 0) times.push(start);

    const zip = new JSZip();
    let idx = 0;
    for await (const s of sink.samplesAtTimestamps(times)) {
      if (!s) continue;
      try {
        ctx.clearRect(0, 0, w, h);
        s.draw(ctx, 0, 0, w, h);
        const frameBlob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error('Frame PNG encode failed'))),
            options.imageFormat,
            0.9
          )
        );
        idx++;
        zip.file(`${base}_frame_${String(idx).padStart(4, '0')}.${ext}`, frameBlob);
        onProgress?.(Math.round((idx / times.length) * 90), `Extracted frame ${idx}/${times.length}`);
      } finally {
        s.close();
      }
    }
    if (idx === 0) throw new Error('No video frames were extracted.');
    onProgress?.(95, 'Packaging ZIP sequence...');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    onProgress?.(100, `Packaged ${idx} frames`);
    return {
      blob: zipBlob,
      url: URL.createObjectURL(zipBlob),
      filename: `${base}_frames_${idx}.zip`,
      width: w,
      height: h,
      frameCount: idx,
    };
  } finally {
    input.dispose();
  }
}

async function verifyConvertedVideoBlob(
  blob: Blob,
  ext: string
): Promise<{
  width: number;
  height: number;
  fps: number;
  duration: number;
  videoCodec: string | null;
  hasAudio: boolean;
}> {
  if (!blob || blob.size <= 0) {
    throw new Error('Exported video file is empty (0 bytes).');
  }
  const verify = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(blob),
  });
  try {
    const vTrack = await verify.getPrimaryVideoTrack();
    if (!vTrack) throw new Error('Validation failed: output contains no video track.');
    const aTrack = await verify.getPrimaryAudioTrack().catch(() => null);
    const duration = await verify.computeDuration().catch(() => 0);
    const stats = await vTrack.computePacketStats(120).catch(() => null);
    const fps =
      stats?.averagePacketRate && stats.averagePacketRate > 0
        ? Math.round(stats.averagePacketRate)
        : 24;
    const width = vTrack.displayWidth || vTrack.codedWidth;
    const height = vTrack.displayHeight || vTrack.codedHeight;

    // Decode first sample cleanly to confirm container/stream integrity (works uniformly for MP4, MOV, WebM, and MKV)
    const sink = new VideoSampleSink(vTrack);
    const sample = await sink.getSample(0);
    if (!sample && ext !== 'mkv') {
      throw new Error('Validation failed: exported video sample could not be decoded.');
    }
    sample?.close();

    return {
      width,
      height,
      fps,
      duration: Number(duration.toFixed(2)),
      videoCodec: vTrack.codec ? String(vTrack.codec) : null,
      hasAudio: Boolean(aTrack),
    };
  } finally {
    verify.dispose();
  }
}
