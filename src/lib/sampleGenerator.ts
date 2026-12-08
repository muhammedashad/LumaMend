import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  AudioBufferSource,
} from 'mediabunny';
import {
  WATERMARK_PROFILES,
  applyForwardWatermarkComposite,
  computeCornerRegion,
} from '@/engine/profiles';

export async function createSyntheticWatermarkedImageFile(
  variant: 'flow-omni-sparkle-48' | 'flow-veo-wordmark' | 'gemini-sparkle' = 'flow-omni-sparkle-48'
): Promise<File> {
  const width = 960;
  const height = 540;
  const rgba = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const nx = x / width;
      const ny = y / height;
      const wave = Math.sin(x * 0.028) * 18 + Math.cos(y * 0.032) * 16;
      const glow = Math.exp(-((nx - 0.65) ** 2 + (ny - 0.45) ** 2) * 6) * 58;
      rgba[idx] = Math.max(14, Math.min(220, Math.round(32 + nx * 70 + wave + glow)));
      rgba[idx + 1] = Math.max(14, Math.min(220, Math.round(38 + ny * 65 + glow * 0.8)));
      rgba[idx + 2] = Math.max(18, Math.min(230, Math.round(78 + (1 - nx) * 75 - wave * 0.4 + glow)));
      rgba[idx + 3] = 255;
    }
  }

  const profile = WATERMARK_PROFILES[variant];
  const region = computeCornerRegion(width, height, profile, 'bottom-right', 1.0);
  const mask = profile.buildMask(region.width, region.height);
  const composited = applyForwardWatermarkComposite(rgba, width, height, mask, region, 1.0);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(composited), width, height), 0, 0);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode sample PNG'))),
      'image/png'
    );
  });

  const name =
    variant === 'flow-veo-wordmark'
      ? 'sample_flow_veo_frame.png'
      : variant === 'gemini-sparkle'
        ? 'sample_gemini_sparkle_frame.png'
        : 'sample_flow_omni_frame.png';
  return new File([blob], name, { type: 'image/png' });
}

export async function createSyntheticWatermarkedVideoFile(): Promise<File> {
  const width = 640;
  const height = 360;
  const fps = 24;
  const durationSec = 2.0;
  const totalFrames = Math.round(fps * durationSec);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D unavailable');

  const profile = WATERMARK_PROFILES['flow-omni-sparkle-48'];
  const mask = profile.buildMask(profile.defaultWidth, profile.defaultHeight);
  const region = computeCornerRegion(width, height, profile, 'bottom-right', 1.0);

  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target,
  });

  const videoSource = new CanvasSource(canvas, {
    codec: 'avc',
    bitrate: 6_000_000,
  });
  output.addVideoTrack(videoSource, { frameRate: fps });

  // Synthesize a clean stereo 48kHz audio track so direct stream copy can be verified end-to-end
  let audioSource: AudioBufferSource | null = null;
  let audioBuffer: AudioBuffer | null = null;
  if (typeof AudioContext !== 'undefined') {
    const sampleRate = 48000;
    const offline = new OfflineAudioContext(2, sampleRate * durationSec, sampleRate);
    const buf = offline.createBuffer(2, sampleRate * durationSec, sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        const t = i / sampleRate;
        const env = Math.sin(Math.min(1, t / 0.1) * Math.PI * 0.5) * Math.exp(-t * 1.1);
        data[i] = Math.sin(2 * Math.PI * (ch === 0 ? 330 : 440) * t) * 0.12 * env;
      }
    }
    audioBuffer = buf;
    audioSource = new AudioBufferSource({
      codec: 'aac',
      bitrate: 128_000,
    });
    output.addAudioTrack(audioSource);
  }

  await output.start();

  const patchRgba = new Uint8ClampedArray(region.width * region.height * 4);
  for (let frame = 0; frame < totalFrames; frame++) {
    const t = frame / fps;
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#181c36');
    grad.addColorStop(0.5, '#2b2454');
    grad.addColorStop(1, '#1a2f4d');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Moving luminous orb across background
    const cx = width * (0.25 + 0.55 * (frame / totalFrames));
    const cy = height * (0.45 + 0.25 * Math.sin(t * 3.1));
    const orb = ctx.createRadialGradient(cx, cy, 8, cx, cy, 130);
    orb.addColorStop(0, 'rgba(139, 92, 246, 0.85)');
    orb.addColorStop(1, 'rgba(109, 124, 255, 0)');
    ctx.fillStyle = orb;
    ctx.fillRect(0, 0, width, height);

    // Composite authentic semi-transparent watermark onto ROI
    const roiImg = ctx.getImageData(region.x, region.y, region.width, region.height);
    patchRgba.set(roiImg.data);
    const composited = applyForwardWatermarkComposite(
      patchRgba,
      region.width,
      region.height,
      mask,
      { x: 0, y: 0, width: region.width, height: region.height },
      1.0
    );
    ctx.putImageData(new ImageData(new Uint8ClampedArray(composited), region.width, region.height), region.x, region.y);

    await videoSource.add(t, 1 / fps);
  }
  videoSource.close();

  if (audioSource && audioBuffer) {
    await audioSource.add(audioBuffer);
    audioSource.close();
  }

  await output.finalize();
  if (!target.buffer) {
    throw new Error('Failed to generate sample MP4');
  }
  return new File([target.buffer], 'sample_flow_omni_clip.mp4', { type: 'video/mp4' });
}
