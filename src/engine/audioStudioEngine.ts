import {
  ALL_FORMATS,
  AudioBufferSink,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  FlacOutputFormat,
  Input,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  WavOutputFormat,
  canEncodeAudio,
} from 'mediabunny';
import { ensureMp3EncoderRegistered } from './formatMatrix';

export type AudioExportFormat = 'mp3' | 'wav' | 'm4a' | 'ogg' | 'flac';

export interface AudioSourceInspection {
  filename: string;
  fileSizeBytes: number;
  sourceContainer: string;
  hasVideoTrack: boolean;
  hasAudioTrack: boolean;
  audioCodec: string | null;
  channels: number;
  sampleRate: number;
  durationSeconds: number;
  tags: {
    title?: string;
    artist?: string;
    album?: string;
    genre?: string;
  };
}

export interface AudioConvertOptions {
  targetFormat: AudioExportFormat;
  bitrateKbps?: 48 | 64 | 96 | 128 | 192 | 256 | 320;
  trimStartSec?: number;
  trimEndSec?: number;
  sampleRateHz?: number | null;
  channels?: 1 | 2 | null;
}

export interface ProcessedAudioResult {
  originalFilename: string;
  outputFilename: string;
  blob: Blob;
  url: string;
  formatLabel: string;
  outputCodec: string;
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  originalSizeBytes: number;
  outputSizeBytes: number;
  processingTimeMs: number;
  warnings: string[];
}

export async function inspectAudioSource(file: File): Promise<AudioSourceInspection> {
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });
  try {
    const [fmt, duration, vTrack, aTrack, rawTags] = await Promise.all([
      input.getFormat(),
      input.computeDuration().catch(() => 0),
      input.getPrimaryVideoTrack().catch(() => null),
      input.getPrimaryAudioTrack().catch(() => null),
      input.getMetadataTags().catch(() => ({})),
    ]);
    if (!aTrack) {
      throw new Error(`No audio track was found in "${file.name}".`);
    }
    return {
      filename: file.name,
      fileSizeBytes: file.size,
      sourceContainer: fmt.name,
      hasVideoTrack: Boolean(vTrack),
      hasAudioTrack: true,
      audioCodec: aTrack.codec ?? null,
      channels: aTrack.numberOfChannels || 2,
      sampleRate: aTrack.sampleRate || 48000,
      durationSeconds: Number(duration.toFixed(2)),
      tags: {
        title: rawTags && 'title' in rawTags ? rawTags.title : undefined,
        artist: rawTags && 'artist' in rawTags ? rawTags.artist : undefined,
        album: rawTags && 'album' in rawTags ? rawTags.album : undefined,
        genre: rawTags && 'genre' in rawTags ? rawTags.genre : undefined,
      },
    };
  } finally {
    input.dispose();
  }
}

export async function extractOrConvertAudio(
  file: File,
  options: AudioConvertOptions,
  callbacks: {
    onProgress?: (pct: number, label: string) => void;
    onCancelReady?: (cancelFn: () => void) => void;
  } = {}
): Promise<ProcessedAudioResult> {
  const startedAt = performance.now();
  await ensureMp3EncoderRegistered();

  const warnings: string[] = [];
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });

  let conversion: Conversion | null = null;
  let canceled = false;

  callbacks.onCancelReady?.(() => {
    canceled = true;
    void conversion?.cancel().catch(() => undefined);
  });

  try {
    const aTrack = await input.getPrimaryAudioTrack();
    if (!aTrack) {
      throw new Error(`"${file.name}" does not contain a decodable audio stream.`);
    }

    const totalDuration = await input.computeDuration().catch(() => 0);
    const bitrate = (options.bitrateKbps ?? 192) * 1000;

    let outputFormat;
    let targetCodec: 'mp3' | 'pcm-s16' | 'aac' | 'opus' | 'flac';
    let ext: string;
    let mime: string;
    let label: string;

    switch (options.targetFormat) {
      case 'mp3':
        outputFormat = new Mp3OutputFormat();
        targetCodec = 'mp3';
        ext = 'mp3';
        mime = 'audio/mpeg';
        label = 'MP3 Audio';
        break;
      case 'wav':
        outputFormat = new WavOutputFormat();
        targetCodec = 'pcm-s16';
        ext = 'wav';
        mime = 'audio/wav';
        label = 'WAV (16-bit PCM)';
        break;
      case 'm4a':
        outputFormat = new Mp4OutputFormat();
        targetCodec = 'aac';
        ext = 'm4a';
        mime = 'audio/mp4';
        label = 'M4A (AAC)';
        break;
      case 'ogg':
        outputFormat = new OggOutputFormat();
        targetCodec = 'opus';
        ext = 'ogg';
        mime = 'audio/ogg';
        label = 'OGG (Opus)';
        break;
      case 'flac': {
        const flacSupported = await canEncodeAudio('flac').catch(() => false);
        if (!flacSupported) {
          throw new Error(
            'FLAC AudioEncoder is not available in this browser engine. Select lossless WAV instead for bit-exact PCM output.'
          );
        }
        outputFormat = new FlacOutputFormat();
        targetCodec = 'flac';
        ext = 'flac';
        mime = 'audio/flac';
        label = 'FLAC (Lossless)';
        break;
      }
    }

    const canEnc = await canEncodeAudio(targetCodec).catch(() => false);
    if (!canEnc) {
      throw new Error(`Browser audio encoder for "${label}" is unavailable.`);
    }

    const target = new BufferTarget();
    const output = new Output({
      format: outputFormat,
      target,
    });

    const trim =
      options.trimStartSec !== undefined || options.trimEndSec !== undefined
        ? {
            start: Math.max(0, options.trimStartSec ?? 0),
            end:
              options.trimEndSec !== undefined &&
              options.trimEndSec > (options.trimStartSec ?? 0)
                ? Math.min(totalDuration || options.trimEndSec, options.trimEndSec)
                : undefined,
          }
        : undefined;

    callbacks.onProgress?.(10, `Initializing ${label} export...`);
    conversion = await Conversion.init({
      input,
      output,
      video: { discard: true },
      trim,
      audio: {
        codec: targetCodec,
        ...(targetCodec === 'pcm-s16' || targetCodec === 'flac' ? {} : { bitrate }),
        ...(options.sampleRateHz ? { sampleRate: options.sampleRateHz } : {}),
        ...(options.channels ? { numberOfChannels: options.channels } : {}),
        // Allow direct stream copy when already target codec without trim/resample
        forceTranscode: Boolean(trim || options.sampleRateHz || options.channels),
      },
      showWarnings: false,
    });

    if (!conversion.isValid) {
      throw new Error(
        `Cannot export "${label}" from this source track. Reason: ${conversion.discardedTracks.map((d) => d.reason).join('; ') || 'incompatible track'}.`
      );
    }

    conversion.onProgress = (p) => {
      const pct = Math.max(10, Math.min(94, Math.round(10 + p * 84)));
      callbacks.onProgress?.(pct, `Encoding ${label}... ${pct}%`);
    };

    await conversion.execute();
    if (canceled || !target.buffer) {
      throw new Error('Audio task canceled by user.');
    }

    const blob = new Blob([target.buffer], { type: mime });
    if (blob.size <= 0) {
      throw new Error(`Encoded ${label} produced an empty file.`);
    }

    callbacks.onProgress?.(96, 'Validating exported audio container...');
    const verifyInput = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(blob),
    });
    let outDuration = totalDuration;
    let outSr = aTrack.sampleRate || 48000;
    let outCh = aTrack.numberOfChannels || 2;
    let outCodec = String(targetCodec);
    try {
      const outA = await verifyInput.getPrimaryAudioTrack();
      if (!outA) {
        throw new Error('Export validation failed: no audio stream in output file.');
      }
      outDuration = await outA.computeDuration().catch(() => totalDuration);
      outSr = outA.sampleRate || outSr;
      outCh = outA.numberOfChannels || outCh;
      outCodec = outA.codec ? String(outA.codec) : outCodec;
    } finally {
      verifyInput.dispose();
    }

    const dotIdx = file.name.lastIndexOf('.');
    const base = dotIdx > 0 ? file.name.slice(0, dotIdx) : file.name;
    const outputFilename = `${base}.${ext}`;
    const url = URL.createObjectURL(blob);
    callbacks.onProgress?.(100, `Validated ${label}`);

    return {
      originalFilename: file.name,
      outputFilename,
      blob,
      url,
      formatLabel: label,
      outputCodec: outCodec,
      durationSeconds: Number(outDuration.toFixed(2)),
      sampleRate: outSr,
      channels: outCh,
      originalSizeBytes: file.size,
      outputSizeBytes: blob.size,
      processingTimeMs: Math.round(performance.now() - startedAt),
      warnings,
    };
  } catch (err) {
    if (canceled || err instanceof ConversionCanceledError) {
      throw new Error('Audio task canceled by user.', { cause: err });
    }
    throw err;
  } finally {
    input.dispose();
  }
}

function buildAudioOutputSpec(targetFormat: AudioExportFormat): {
  outputFormat: Mp3OutputFormat | WavOutputFormat | Mp4OutputFormat | OggOutputFormat | FlacOutputFormat;
  codec: 'mp3' | 'pcm-s16' | 'aac' | 'opus' | 'flac';
  ext: string;
  mime: string;
  label: string;
} {
  switch (targetFormat) {
    case 'mp3':
      return { outputFormat: new Mp3OutputFormat(), codec: 'mp3', ext: 'mp3', mime: 'audio/mpeg', label: 'MP3 Audio' };
    case 'wav':
      return { outputFormat: new WavOutputFormat(), codec: 'pcm-s16', ext: 'wav', mime: 'audio/wav', label: 'WAV (16-bit PCM)' };
    case 'm4a':
      return { outputFormat: new Mp4OutputFormat(), codec: 'aac', ext: 'm4a', mime: 'audio/mp4', label: 'M4A (AAC)' };
    case 'ogg':
      return { outputFormat: new OggOutputFormat(), codec: 'opus', ext: 'ogg', mime: 'audio/ogg', label: 'OGG (Opus)' };
    case 'flac':
      return { outputFormat: new FlacOutputFormat(), codec: 'flac', ext: 'flac', mime: 'audio/flac', label: 'FLAC (Lossless)' };
  }
}

async function decodeTrackToStereoPcm(
  file: File,
  targetSr: number
): Promise<{ left: Float32Array; right: Float32Array; durationSeconds: number; sampleRate: number }> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    const aTrack = await input.getPrimaryAudioTrack();
    if (!aTrack) throw new Error(`No audio track found in "${file.name}".`);
    const dur = await input.computeDuration().catch(() => 0);
    const sink = new AudioBufferSink(aTrack);
    const chunksL: Float32Array[] = [];
    const chunksR: Float32Array[] = [];
    let totalSamples = 0;

    for await (const item of sink.buffers(0, Math.max(0.01, dur))) {
      const buf = item.buffer;
      const srcSr = buf.sampleRate;
      const inL = buf.getChannelData(0);
      const inR = buf.numberOfChannels > 1 ? buf.getChannelData(1) : inL;
      const step = srcSr / targetSr;
      const outLen = Math.max(1, Math.floor(buf.length / step));
      const outL = new Float32Array(outLen);
      const outR = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const pos = Math.min(buf.length - 1, i * step);
        const i0 = Math.floor(pos);
        const i1 = Math.min(buf.length - 1, i0 + 1);
        const f = pos - i0;
        outL[i] = inL[i0] * (1 - f) + inL[i1] * f;
        outR[i] = inR[i0] * (1 - f) + inR[i1] * f;
      }
      chunksL.push(outL);
      chunksR.push(outR);
      totalSamples += outLen;
    }

    const left = new Float32Array(totalSamples);
    const right = new Float32Array(totalSamples);
    let off = 0;
    for (let i = 0; i < chunksL.length; i++) {
      left.set(chunksL[i], off);
      right.set(chunksR[i], off);
      off += chunksL[i].length;
    }
    return { left, right, durationSeconds: totalSamples / targetSr, sampleRate: targetSr };
  } finally {
    input.dispose();
  }
}

export async function normalizeAudioVolume(
  file: File,
  options: {
    targetFormat: AudioExportFormat;
    targetPeakDb: -1 | -3 | -6;
    bitrateKbps?: 128 | 192 | 256 | 320;
  },
  onProgress?: (pct: number, label: string) => void
): Promise<ProcessedAudioResult & { peakGainAppliedDb: number; inputPeakDb: number }> {
  const startedAt = performance.now();
  await ensureMp3EncoderRegistered();
  const spec = buildAudioOutputSpec(options.targetFormat);
  const canEnc = await canEncodeAudio(spec.codec).catch(() => false);
  if (!canEnc) throw new Error(`Encoder for ${spec.label} unavailable.`);

  onProgress?.(15, 'Decoding & analyzing peak audio amplitude...');
  const pcm = await decodeTrackToStereoPcm(file, 44100);
  let maxAbs = 1e-6;
  for (let i = 0; i < pcm.left.length; i++) {
    const a = Math.max(Math.abs(pcm.left[i]), Math.abs(pcm.right[i]));
    if (a > maxAbs) maxAbs = a;
  }
  const inputPeakDb = Number((20 * Math.log10(maxAbs)).toFixed(2));
  const targetLinear = Math.pow(10, options.targetPeakDb / 20);
  const gain = Math.min(16, targetLinear / maxAbs);
  const peakGainAppliedDb = Number((20 * Math.log10(gain)).toFixed(2));

  onProgress?.(45, `Normalizing gain (${peakGainAppliedDb >= 0 ? '+' : ''}${peakGainAppliedDb} dB)...`);
  const outBuf = new AudioBuffer({
    length: pcm.left.length,
    numberOfChannels: 2,
    sampleRate: pcm.sampleRate,
  });
  const ch0 = outBuf.getChannelData(0);
  const ch1 = outBuf.getChannelData(1);
  for (let i = 0; i < pcm.left.length; i++) {
    ch0[i] = Math.max(-0.99, Math.min(0.99, pcm.left[i] * gain));
    ch1[i] = Math.max(-0.99, Math.min(0.99, pcm.right[i] * gain));
  }

  onProgress?.(65, `Encoding normalized ${spec.label}...`);
  const target = new BufferTarget();
  const output = new Output({ format: spec.outputFormat, target });
  const aSrc = new AudioBufferSource({
    codec: spec.codec,
    ...(spec.codec === 'pcm-s16' || spec.codec === 'flac'
      ? {}
      : { bitrate: (options.bitrateKbps ?? 192) * 1000 }),
  });
  output.addAudioTrack(aSrc);
  await output.start();
  await aSrc.add(outBuf);
  aSrc.close();
  await output.finalize();

  if (!target.buffer) throw new Error('Normalized audio buffer is empty.');
  const blob = new Blob([target.buffer], { type: spec.mime });
  const base = file.name.replace(/\.[^.]+$/, '');
  onProgress?.(100, `Normalized (${options.targetPeakDb} dBFS peak)`);

  return {
    originalFilename: file.name,
    outputFilename: `${base}_normalized.${spec.ext}`,
    blob,
    url: URL.createObjectURL(blob),
    formatLabel: spec.label,
    outputCodec: spec.codec,
    durationSeconds: Number(pcm.durationSeconds.toFixed(2)),
    sampleRate: pcm.sampleRate,
    channels: 2,
    originalSizeBytes: file.size,
    outputSizeBytes: blob.size,
    processingTimeMs: Math.round(performance.now() - startedAt),
    warnings: [],
    peakGainAppliedDb,
    inputPeakDb,
  };
}

export async function mergeAudioTracks(
  files: File[],
  options: { targetFormat: AudioExportFormat; bitrateKbps?: 128 | 192 | 256 | 320 },
  onProgress?: (pct: number, label: string) => void
): Promise<ProcessedAudioResult> {
  if (files.length < 2) throw new Error('Select at least 2 audio files to merge.');
  const startedAt = performance.now();
  await ensureMp3EncoderRegistered();
  const spec = buildAudioOutputSpec(options.targetFormat);
  const canEnc = await canEncodeAudio(spec.codec).catch(() => false);
  if (!canEnc) throw new Error(`Encoder for ${spec.label} unavailable.`);

  const sampleRate = 44100;
  const decodedTracks: Array<{ left: Float32Array; right: Float32Array }> = [];
  let totalLen = 0;

  for (let i = 0; i < files.length; i++) {
    onProgress?.(Math.round((i / files.length) * 60), `Decoding track ${i + 1}/${files.length}: ${files[i].name}`);
    const track = await decodeTrackToStereoPcm(files[i], sampleRate);
    decodedTracks.push({ left: track.left, right: track.right });
    totalLen += track.left.length;
  }

  onProgress?.(70, `Concatenating ${files.length} tracks...`);
  const merged = new AudioBuffer({ length: Math.max(1, totalLen), numberOfChannels: 2, sampleRate });
  const m0 = merged.getChannelData(0);
  const m1 = merged.getChannelData(1);
  let off = 0;
  for (const t of decodedTracks) {
    m0.set(t.left, off);
    m1.set(t.right, off);
    off += t.left.length;
  }

  const target = new BufferTarget();
  const output = new Output({ format: spec.outputFormat, target });
  const aSrc = new AudioBufferSource({
    codec: spec.codec,
    ...(spec.codec === 'pcm-s16' || spec.codec === 'flac'
      ? {}
      : { bitrate: (options.bitrateKbps ?? 192) * 1000 }),
  });
  output.addAudioTrack(aSrc);
  await output.start();
  await aSrc.add(merged);
  aSrc.close();
  await output.finalize();

  if (!target.buffer) throw new Error('Merged audio buffer is empty.');
  const blob = new Blob([target.buffer], { type: spec.mime });
  onProgress?.(100, `Merged ${files.length} audio tracks`);

  return {
    originalFilename: files[0].name,
    outputFilename: `lumamend_merged_${files.length}_tracks.${spec.ext}`,
    blob,
    url: URL.createObjectURL(blob),
    formatLabel: spec.label,
    outputCodec: spec.codec,
    durationSeconds: Number((totalLen / sampleRate).toFixed(2)),
    sampleRate,
    channels: 2,
    originalSizeBytes: files.reduce((s, f) => s + f.size, 0),
    outputSizeBytes: blob.size,
    processingTimeMs: Math.round(performance.now() - startedAt),
    warnings: [],
  };
}

export async function compressAudioWithTarget(
  file: File,
  info: AudioSourceInspection,
  options: {
    targetFormat: AudioExportFormat;
    mode: 'bitrate' | 'target-size';
    bitrateKbps: 48 | 64 | 96 | 128 | 192;
    sampleRateHz?: number | null;
    channels?: 1 | 2 | null;
    targetSizeKb?: number;
  },
  callbacks: { onProgress?: (pct: number, label: string) => void } = {}
): Promise<ProcessedAudioResult & { targetAchieved: boolean; appliedBitrateKbps: number }> {
  const allowedRates: Array<48 | 64 | 96 | 128 | 192> = [48, 64, 96, 128, 192];
  let chosenRate = options.bitrateKbps;

  if (options.mode === 'target-size' && options.targetSizeKb && info.durationSeconds > 0.1) {
    const desiredBitsPerSec = (options.targetSizeKb * 1024 * 8) / info.durationSeconds;
    const estKbps = Math.max(48, Math.round(desiredBitsPerSec / 1000));
    // Pick highest standard bitrate tier <= estKbps
    chosenRate = 48;
    for (const r of allowedRates) {
      if (r <= estKbps) chosenRate = r;
    }
  }

  let res = await extractOrConvertAudio(
    file,
    {
      targetFormat: options.targetFormat,
      bitrateKbps: chosenRate,
      sampleRateHz: options.sampleRateHz,
      channels: options.channels,
    },
    callbacks
  );

  let targetAchieved = true;
  if (options.mode === 'target-size' && options.targetSizeKb) {
    const targetBytes = options.targetSizeKb * 1024;
    if (res.outputSizeBytes > targetBytes && chosenRate > 48) {
      const nextLower = allowedRates.filter((r) => r < chosenRate).pop();
      if (nextLower) {
        URL.revokeObjectURL(res.url);
        chosenRate = nextLower;
        res = await extractOrConvertAudio(
          file,
          {
            targetFormat: options.targetFormat,
            bitrateKbps: chosenRate,
            sampleRateHz: options.sampleRateHz,
            channels: 1,
          },
          callbacks
        );
      }
    }
    targetAchieved = res.outputSizeBytes <= targetBytes;
    if (!targetAchieved) {
      res.warnings.push(
        `Even at ${chosenRate} kbps minimum acceptable audio bitrate, ${info.durationSeconds}s outputs ${Math.round(res.outputSizeBytes / 1024)} KB (requested ${options.targetSizeKb} KB). Trim duration or choose mono 48 kbps for speech.`
      );
    }
  }

  const dot = res.outputFilename.lastIndexOf('.');
  const base = dot > 0 ? res.outputFilename.slice(0, dot) : res.outputFilename;
  const ext = dot > 0 ? res.outputFilename.slice(dot + 1) : 'mp3';
  return {
    ...res,
    outputFilename: `${base}_compressed.${ext}`,
    targetAchieved,
    appliedBitrateKbps: chosenRate,
  };
}

export async function decodeMediaToMono16kPcm(file: File): Promise<{
  pcm16k: Float32Array;
  durationSeconds: number;
}> {
  const track = await decodeTrackToStereoPcm(file, 16000);
  const mono = new Float32Array(track.left.length);
  for (let i = 0; i < mono.length; i++) {
    mono[i] = 0.5 * (track.left[i] + track.right[i]);
  }
  return { pcm16k: mono, durationSeconds: track.durationSeconds };
}
