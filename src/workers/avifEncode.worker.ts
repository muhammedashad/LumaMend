import avifEncode, { init as initAvifEncoder } from '@jsquash/avif/encode';
import avifEncWasmUrl from '@jsquash/avif/codec/enc/avif_enc.wasm?url';

interface AvifEncodeWorkerRequest {
  jobId: number;
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
  quality: number;
  qualityAlpha: number;
  speed: number;
  subsample: 0 | 1 | 2 | 3;
  lossless: boolean;
}

interface AvifEncodeWorkerResponse {
  jobId: number;
  avifBuffer?: ArrayBuffer;
  error?: string;
}

let initPromise: Promise<unknown> | null = null;

async function ensureEncoderInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = initAvifEncoder({
      locateFile: (file: string) => {
        if (file.endsWith('.wasm')) return avifEncWasmUrl;
        return file;
      },
    });
  }
  await initPromise;
}

self.onmessage = async (event: MessageEvent<AvifEncodeWorkerRequest>) => {
  const { jobId, width, height, rgbaBuffer, quality, qualityAlpha, speed, subsample, lossless } =
    event.data;
  try {
    await ensureEncoderInitialized();
    const imgData = new ImageData(new Uint8ClampedArray(rgbaBuffer), width, height);
    const outBuffer = await avifEncode(imgData, {
      quality,
      qualityAlpha,
      speed,
      subsample,
      lossless,
      bitDepth: 8,
    });
    const copy = new Uint8Array(outBuffer.byteLength);
    copy.set(new Uint8Array(outBuffer));
    self.postMessage(
      {
        jobId,
        avifBuffer: copy.buffer,
      } satisfies AvifEncodeWorkerResponse,
      { transfer: [copy.buffer] }
    );
  } catch (err) {
    self.postMessage({
      jobId,
      error: err instanceof Error ? err.message : 'AVIF WASM worker encode failed.',
    } satisfies AvifEncodeWorkerResponse);
  }
};
