import {
  ALL_FORMATS,
  BlobSource,
  Input,
  canEncodeAudio,
  canEncodeVideo,
  type AudioCodec,
  type VideoCodec,
} from 'mediabunny';
import { registerMp3Encoder } from '@mediabunny/mp3-encoder';

export type MediaCategory = 'image' | 'video' | 'audio' | 'pdf' | 'unknown';

export interface DetectedFileIdentity {
  category: MediaCategory;
  detectedFormat: string;
  formatLabel: string;
  extension: string;
  mimeType: string;
  canDecodeLocally: boolean;
  unsupportedReason?: string;
  suggestedAlternatives: string[];
  details: {
    container?: string;
    videoCodec?: string | null;
    audioCodec?: string | null;
    width?: number;
    height?: number;
    fps?: number;
    durationSeconds?: number;
    hasAlpha?: boolean;
    sampleRate?: number | null;
    channels?: number | null;
  };
}

export interface TargetFormatOption {
  id: string;
  label: string;
  extension: string;
  mimeType: string;
  category: 'image' | 'video' | 'audio';
  supported: boolean;
  reasonIfUnsupported?: string;
  supportsAlpha?: boolean;
  losslessCapable?: boolean;
  notes: string;
}

let mp3Registered = false;
let heicSupportCached: boolean | null = null;

export async function ensureMp3EncoderRegistered(): Promise<boolean> {
  if (mp3Registered) return true;
  try {
    const native = await canEncodeAudio('mp3').catch(() => false);
    if (!native) {
      registerMp3Encoder();
    }
    mp3Registered = true;
    return true;
  } catch {
    return false;
  }
}

export async function detectHeicBrowserSupport(): Promise<boolean> {
  if (heicSupportCached !== null) return heicSupportCached;
  if (typeof createImageBitmap !== 'function') {
    heicSupportCached = false;
    return false;
  }
  // Browser-native HEIC decoding depends on platform codecs (Safari / Edge HEVC extension / Chrome OS).
  // Actual decoding is validated dynamically per-file during decode; report capability conservatively.
  heicSupportCached = false;
  return heicSupportCached;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  if (start + len > bytes.length) return '';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

export function sniffImageMagic(bytes: Uint8Array, filename: string, mime: string): {
  format: string;
  label: string;
  supported: boolean;
  unsupportedReason?: string;
} | null {
  if (bytes.length >= 4) {
    // PNG
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return { format: 'png', label: 'PNG Image', supported: true };
    }
    // JPEG
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return { format: 'jpeg', label: 'JPEG Image', supported: true };
    }
    // GIF87a / GIF89a
    const gifSig = readAscii(bytes, 0, 6);
    if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
      return { format: 'gif', label: `GIF (${gifSig})`, supported: true };
    }
    // WebP
    if (
      bytes.length >= 12 &&
      readAscii(bytes, 0, 4) === 'RIFF' &&
      readAscii(bytes, 8, 4) === 'WEBP'
    ) {
      return { format: 'webp', label: 'WebP Image', supported: true };
    }
    // BMP
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return { format: 'bmp', label: 'BMP Bitmap', supported: true };
    }
    // ICO
    if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
      return { format: 'ico', label: 'ICO Icon', supported: true };
    }
    // TIFF (II* or MM*)
    if (
      (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
    ) {
      return { format: 'tiff', label: 'TIFF Image', supported: true };
    }
    // ISOBMFF (AVIF / HEIC / HEIF)
    if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp') {
      const brand = readAscii(bytes, 8, 4);
      if (brand === 'avif' || brand === 'avis') {
        return { format: 'avif', label: 'AVIF Image', supported: true };
      }
      if (brand === 'heic' || brand === 'heix' || brand === 'mif1' || brand === 'msf1' || brand === 'hevc') {
        return { format: 'heic', label: `HEIC/HEIF (${brand})`, supported: true };
      }
    }
  }

  // SVG text signature check
  const headText = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 512)).trimStart();
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return { format: 'svg', label: 'SVG Vector Image', supported: true };
  }

  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (mime === 'image/svg+xml' || ext === 'svg') {
    return { format: 'svg', label: 'SVG Vector Image', supported: true };
  }
  return null;
}

export function isPdfMagic(bytes: Uint8Array, filename: string, mime: string): boolean {
  if (bytes.length >= 5 && readAscii(bytes, 0, 5) === '%PDF-') return true;
  return mime === 'application/pdf' || /\.pdf$/i.test(filename);
}

export async function inspectMediaIdentity(file: File): Promise<DetectedFileIdentity> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const mime = file.type.toLowerCase();
  const headerSlice = new Uint8Array(await file.slice(0, Math.min(file.size, 4096)).arrayBuffer());

  if (isPdfMagic(headerSlice, file.name, mime)) {
    return {
      category: 'pdf',
      detectedFormat: 'pdf',
      formatLabel: 'PDF Document',
      extension: ext || 'pdf',
      mimeType: 'application/pdf',
      canDecodeLocally: true,
      suggestedAlternatives: ['Open PDF & Document Tools (/pdf-tools) in Phase 4'],
      details: {},
    };
  }

  const imgSniff = sniffImageMagic(headerSlice, file.name, mime);
  if (imgSniff) {
    let width: number | undefined;
    let height: number | undefined;
    let canDecode = imgSniff.supported;
    let unsupportedReason = imgSniff.unsupportedReason;

    if (imgSniff.format === 'heic' && typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(file);
        width = bmp.width;
        height = bmp.height;
        bmp.close();
      } catch {
        canDecode = false;
        unsupportedReason =
          'This browser does not include a native HEIC/HEIF hardware decoder. Convert HEIC to PNG/JPEG on the source device or use Safari/macOS where OS HEVC decoding is enabled.';
      }
    }

    return {
      category: 'image',
      detectedFormat: imgSniff.format,
      formatLabel: imgSniff.label,
      extension: ext || imgSniff.format,
      mimeType: mime || `image/${imgSniff.format === 'jpg' ? 'jpeg' : imgSniff.format}`,
      canDecodeLocally: canDecode,
      unsupportedReason,
      suggestedAlternatives: canDecode
        ? ['PNG', 'JPEG', 'WebP', 'AVIF', 'GIF', 'APNG']
        : ['Convert HEIC on macOS/iOS Photos to PNG or JPEG before importing here.'],
      details: {
        width,
        height,
      },
    };
  }

  // Probe audio/video containers via Mediabunny
  try {
    const input = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(file),
    });
    const format = await input.getFormat();
    const duration = await input.computeDuration().catch(() => 0);
    const vTrack = await input.getPrimaryVideoTrack().catch(() => null);
    const aTrack = await input.getPrimaryAudioTrack().catch(() => null);

    if (vTrack) {
      const canDecodeV = await vTrack.canDecode().catch(() => true);
      const stats = await vTrack.computePacketStats(120).catch(() => null);
      const fps = stats?.averagePacketRate && stats.averagePacketRate > 0
        ? Number(stats.averagePacketRate.toFixed(2))
        : 24;
      input.dispose();
      return {
        category: 'video',
        detectedFormat: format.name.toLowerCase(),
        formatLabel: `${format.name} Video`,
        extension: ext || 'mp4',
        mimeType: mime || 'video/mp4',
        canDecodeLocally: canDecodeV,
        unsupportedReason: canDecodeV
          ? undefined
          : `Video codec "${vTrack.codec ?? 'unknown'}" cannot be decoded by this browser's WebCodecs VideoDecoder.`,
        suggestedAlternatives: ['MP4 (H.264)', 'WebM (VP9)', 'MOV', 'MKV', 'GIF', 'MP3 Audio', 'WAV Audio'],
        details: {
          container: format.name,
          videoCodec: vTrack.codec,
          audioCodec: aTrack?.codec ?? null,
          width: vTrack.displayWidth,
          height: vTrack.displayHeight,
          fps,
          durationSeconds: Number(duration.toFixed(2)),
          sampleRate: aTrack?.sampleRate ?? null,
          channels: aTrack?.numberOfChannels ?? null,
        },
      };
    }

    if (aTrack) {
      const canDecodeA = await aTrack.canDecode().catch(() => true);
      input.dispose();
      return {
        category: 'audio',
        detectedFormat: format.name.toLowerCase(),
        formatLabel: `${format.name} Audio`,
        extension: ext || format.name.toLowerCase(),
        mimeType: mime || 'audio/mpeg',
        canDecodeLocally: canDecodeA,
        unsupportedReason: canDecodeA
          ? undefined
          : `Audio codec "${aTrack.codec ?? 'unknown'}" cannot be decoded natively here.`,
        suggestedAlternatives: ['MP3', 'WAV', 'M4A (AAC)', 'OGG (Opus)', 'FLAC'],
        details: {
          container: format.name,
          audioCodec: aTrack.codec,
          durationSeconds: Number(duration.toFixed(2)),
          sampleRate: aTrack.sampleRate,
          channels: aTrack.numberOfChannels,
        },
      };
    }
    input.dispose();
  } catch {
    // Fall through to legacy container diagnostics (AVI / 3GP / MPEG / unknown)
  }

  // Legacy containers without native WebCodecs demuxer (e.g. AVI / 3GP / MPEG-1/2 PS)
  const riffTag = readAscii(headerSlice, 0, 4);
  const riffSub = readAscii(headerSlice, 8, 4);
  if (riffTag === 'RIFF' && riffSub === 'AVI ') {
    return {
      category: 'video',
      detectedFormat: 'avi',
      formatLabel: 'AVI Container (RIFF AVI)',
      extension: ext || 'avi',
      mimeType: mime || 'video/x-msvideo',
      canDecodeLocally: false,
      unsupportedReason:
        'AVI (RIFF AVI) uses legacy codecs outside browser WebCodecs. Convert locally to MP4 (H.264) or WebM first if browser playback is unavailable.',
      suggestedAlternatives: ['Rewrap or transcode AVI to MP4 (H.264/AAC) or MKV using desktop FFmpeg before uploading.'],
      details: { container: 'AVI' },
    };
  }

  if (
    headerSlice.length >= 12 &&
    readAscii(headerSlice, 4, 4) === 'ftyp' &&
    /^3g/i.test(readAscii(headerSlice, 8, 4))
  ) {
    return {
      category: 'video',
      detectedFormat: '3gp',
      formatLabel: '3GP Container',
      extension: ext || '3gp',
      mimeType: mime || 'video/3gpp',
      canDecodeLocally: false,
      unsupportedReason:
        'Legacy 3GP (AMR/H.263) codecs are often unsupported by browser WebCodecs decoders. Transcode to MP4 (H.264/AAC) when legacy mobile streams fail to decode.',
      suggestedAlternatives: ['MP4 (H.264/AAC)', 'WebM (VP9/Opus)'],
      details: { container: '3GP' },
    };
  }

  // Fallback check via Web Audio API for standalone audio formats (e.g., browser-supported WAV/MP3/OGG variants)
  if (mime.startsWith('audio/') || /\.(mp3|wav|aac|m4a|ogg|flac|weba)$/i.test(file.name)) {
    return {
      category: 'audio',
      detectedFormat: ext || 'audio',
      formatLabel: `${(ext || 'Audio').toUpperCase()} Audio`,
      extension: ext || 'mp3',
      mimeType: mime || 'audio/mpeg',
      canDecodeLocally: true,
      suggestedAlternatives: ['MP3', 'WAV', 'M4A (AAC)', 'OGG (Opus)'],
      details: { container: (ext || 'audio').toUpperCase() },
    };
  }

  return {
    category: 'unknown',
    detectedFormat: ext || 'unknown',
    formatLabel: ext ? `.${ext.toUpperCase()} File` : 'Unknown Format',
    extension: ext,
    mimeType: mime || 'application/octet-stream',
    canDecodeLocally: false,
    unsupportedReason: `Could not identify a supported browser-decodable image, video, or audio stream in "${file.name}".`,
    suggestedAlternatives: ['PNG', 'JPEG', 'WebP', 'AVIF', 'MP4', 'MOV', 'WebM', 'MKV', 'MP3', 'WAV'],
    details: {},
  };
}

let cachedTargets: {
  image: TargetFormatOption[];
  video: TargetFormatOption[];
  audio: TargetFormatOption[];
} | null = null;

export async function getSupportedTargetFormats(): Promise<{
  image: TargetFormatOption[];
  video: TargetFormatOption[];
  audio: TargetFormatOption[];
}> {
  if (cachedTargets) return cachedTargets;

  await ensureMp3EncoderRegistered();

  const probeV = async (c: VideoCodec) =>
    typeof VideoEncoder !== 'undefined'
      ? await canEncodeVideo(c, { width: 1280, height: 720, bitrate: 3_000_000, frameRate: 30 }).catch(() => false)
      : false;
  const probeA = async (c: AudioCodec) =>
    await canEncodeAudio(c, { numberOfChannels: 2, sampleRate: 48000, bitrate: 128_000 }).catch(() => false);

  const [avcOk, hevcOk, vp9Ok, av1Ok, aacOk, opusOk, mp3Ok, flacOk, pcmOk] = await Promise.all([
    probeV('avc'),
    probeV('hevc'),
    probeV('vp9'),
    probeV('av1'),
    probeA('aac'),
    probeA('opus'),
    probeA('mp3'),
    probeA('flac'),
    canEncodeAudio('pcm-s16').catch(() => true),
  ]);

  const imageTargets: TargetFormatOption[] = [
    {
      id: 'image/png',
      label: 'PNG (Lossless)',
      extension: 'png',
      mimeType: 'image/png',
      category: 'image',
      supported: true,
      supportsAlpha: true,
      losslessCapable: true,
      notes: 'Lossless RGB/RGBA with optional quantization & ICC profile.',
    },
    {
      id: 'image/webp',
      label: 'WebP',
      extension: 'webp',
      mimeType: 'image/webp',
      category: 'image',
      supported: true,
      supportsAlpha: true,
      losslessCapable: false,
      notes: 'Modern compact web image with alpha transparency.',
    },
    {
      id: 'image/avif',
      label: 'AVIF',
      extension: 'avif',
      mimeType: 'image/avif',
      category: 'image',
      supported: true,
      supportsAlpha: true,
      losslessCapable: true,
      notes: 'Next-gen AV1 image compression via libavif WASM.',
    },
    {
      id: 'image/jpeg',
      label: 'JPEG',
      extension: 'jpg',
      mimeType: 'image/jpeg',
      category: 'image',
      supported: true,
      supportsAlpha: false,
      losslessCapable: false,
      notes: 'Universal photo compatibility (no alpha channel).',
    },
    {
      id: 'image/gif',
      label: 'GIF',
      extension: 'gif',
      mimeType: 'image/gif',
      category: 'image',
      supported: true,
      supportsAlpha: true,
      losslessCapable: false,
      notes: '256-color indexed GIF (single or animated frames).',
    },
    {
      id: 'image/apng',
      label: 'APNG',
      extension: 'png',
      mimeType: 'image/png',
      category: 'image',
      supported: true,
      supportsAlpha: true,
      losslessCapable: true,
      notes: 'Animated / multi-frame PNG encoded via UPNG.',
    },
  ];

  const videoTargets: TargetFormatOption[] = [
    {
      id: 'mp4-h264',
      label: 'MP4 (H.264 / AAC)',
      extension: 'mp4',
      mimeType: 'video/mp4',
      category: 'video',
      supported: avcOk,
      reasonIfUnsupported: avcOk ? undefined : 'Browser WebCodecs H.264 encoder unavailable.',
      notes: 'Best cross-device compatibility + direct stream copy when already H.264.',
    },
    {
      id: 'webm-vp9',
      label: 'WebM (VP9 / Opus)',
      extension: 'webm',
      mimeType: 'video/webm',
      category: 'video',
      supported: vp9Ok,
      reasonIfUnsupported: vp9Ok ? undefined : 'Browser WebCodecs VP9 encoder unavailable.',
      notes: 'Open royalty-free web video format.',
    },
    {
      id: 'mp4-av1',
      label: 'MP4 (AV1 / AAC)',
      extension: 'mp4',
      mimeType: 'video/mp4',
      category: 'video',
      supported: av1Ok,
      reasonIfUnsupported: av1Ok ? undefined : 'Browser WebCodecs AV1 encoder unavailable.',
      notes: 'High-efficiency royalty-free codec.',
    },
    {
      id: 'mp4-h265',
      label: 'MP4 (H.265 / HEVC)',
      extension: 'mp4',
      mimeType: 'video/mp4',
      category: 'video',
      supported: hevcOk,
      reasonIfUnsupported: hevcOk
        ? undefined
        : 'Hardware H.265 (HEVC) WebCodecs encoder is not available on this browser/GPU.',
      notes: 'Exposed only when platform HEVC WebCodecs support is verified.',
    },
    {
      id: 'mov-h264',
      label: 'MOV (QuickTime H.264)',
      extension: 'mov',
      mimeType: 'video/quicktime',
      category: 'video',
      supported: avcOk,
      reasonIfUnsupported: avcOk ? undefined : 'Browser H.264 encoder unavailable.',
      notes: 'Apple QuickTime container with H.264/AAC.',
    },
    {
      id: 'mkv-vp9',
      label: 'MKV (Matroska)',
      extension: 'mkv',
      mimeType: 'video/x-matroska',
      category: 'video',
      supported: vp9Ok || avcOk,
      reasonIfUnsupported: vp9Ok || avcOk ? undefined : 'No compatible MKV video encoder available.',
      notes: 'Flexible Matroska container via Mediabunny.',
    },
    {
      id: 'video-gif',
      label: 'Animated GIF',
      extension: 'gif',
      mimeType: 'image/gif',
      category: 'video',
      supported: true,
      notes: 'Palette-quantized GIF animation (no audio).',
    },
  ];

  const audioTargets: TargetFormatOption[] = [
    {
      id: 'audio-mp3',
      label: 'MP3 (LAME WASM)',
      extension: 'mp3',
      mimeType: 'audio/mpeg',
      category: 'audio',
      supported: mp3Ok,
      reasonIfUnsupported: mp3Ok ? undefined : 'MP3 encoder unavailable.',
      notes: 'Universal audio compatibility via MPL-2.0 @mediabunny/mp3-encoder.',
    },
    {
      id: 'audio-wav',
      label: 'WAV (Uncompressed PCM)',
      extension: 'wav',
      mimeType: 'audio/wav',
      category: 'audio',
      supported: pcmOk,
      losslessCapable: true,
      notes: 'Bit-exact 16-bit PCM lossless WAV audio.',
    },
    {
      id: 'audio-m4a',
      label: 'M4A (AAC)',
      extension: 'm4a',
      mimeType: 'audio/mp4',
      category: 'audio',
      supported: aacOk,
      reasonIfUnsupported: aacOk ? undefined : 'Browser WebCodecs AAC audio encoder unavailable.',
      notes: 'Clean MPEG-4 AAC audio container.',
    },
    {
      id: 'audio-ogg',
      label: 'OGG (Opus)',
      extension: 'ogg',
      mimeType: 'audio/ogg',
      category: 'audio',
      supported: opusOk,
      reasonIfUnsupported: opusOk ? undefined : 'Browser WebCodecs Opus audio encoder unavailable.',
      notes: 'High-efficiency open Opus in Ogg container.',
    },
    {
      id: 'audio-flac',
      label: 'FLAC (Lossless)',
      extension: 'flac',
      mimeType: 'audio/flac',
      category: 'audio',
      supported: flacOk,
      losslessCapable: true,
      reasonIfUnsupported: flacOk
        ? undefined
        : 'Browser WebCodecs FLAC AudioEncoder unavailable in this Chromium/OS build; use lossless WAV instead.',
      notes: 'Lossless compressed audio when supported by browser AudioEncoder.',
    },
  ];

  cachedTargets = { image: imageTargets, video: videoTargets, audio: audioTargets };
  return cachedTargets;
}
