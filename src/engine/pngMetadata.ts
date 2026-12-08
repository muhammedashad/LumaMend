import type { ColorMetadataReport } from './types';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

// IEEE 802.3 CRC32 lookup table for PNG chunk integrity
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readU32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) |
      (buf[offset + 1] << 16) |
      (buf[offset + 2] << 8) |
      buf[offset + 3]) >>>
    0
  );
}

function writeU32BE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function isPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

function asciiString(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

export interface PngPreservedChunks {
  iccpChunkData?: Uint8Array;
  srgbChunkData?: Uint8Array;
  physChunkData?: Uint8Array;
  gammaChunkData?: Uint8Array;
  chrmChunkData?: Uint8Array;
}

export interface ExtractedColorMetadata {
  report: ColorMetadataReport;
  pngChunks: PngPreservedChunks;
}

/**
 * Non-destructively detects C2PA / JUMBF Content Credentials manifests in uploaded
 * image/video containers so the studio can disclose provenance validation status
 * accurately when image pixels are edited (never strips or falsifies manifests).
 */
export function detectC2paContentCredentials(
  bytes: Uint8Array
): { present: boolean; note?: string } {
  const scanLen = Math.min(bytes.length, 512 * 1024);
  if (scanLen < 16) return { present: false };
  let ascii = '';
  for (let i = 0; i < scanLen; i++) {
    const b = bytes[i];
    ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : ' ';
  }
  const hasCabx = ascii.includes('caBX');
  const hasC2pa = /\bc2pa(\.assertions|\.|\/manifest|)|\bjumb\b|c2pa\.claim/i.test(ascii);
  if (hasCabx || hasC2pa) {
    return {
      present: true,
      note: 'C2PA Content Credentials manifest detected in source file. Exporting edited pixels invalidates signed C2PA assertions on derivative outputs (source remains untouched; invisible SynthID untouched).',
    };
  }
  return { present: false };
}

/**
 * Inspects PNG, JPEG, or WebP binary payloads for embedded ICC color profiles,
 * sRGB intent, physical pixel density (pHYs), and C2PA provenance manifests.
 */
export function extractColorMetadata(bytes: Uint8Array, mimeType: string): ExtractedColorMetadata {
  const c2pa = detectC2paContentCredentials(bytes);
  let res: ExtractedColorMetadata;
  if (isPngSignature(bytes) || mimeType === 'image/png') {
    res = extractFromPng(bytes);
  } else if ((bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8) || mimeType === 'image/jpeg') {
    res = extractFromJpeg(bytes);
  } else if (mimeType === 'image/webp') {
    res = extractFromWebP(bytes);
  } else {
    res = {
      report: {
        iccProfilePresent: false,
        colorSpaceDescription: 'Standard sRGB (browser decoded)',
      },
      pngChunks: {},
    };
  }
  if (c2pa.present) {
    res.report.c2paPresent = true;
    res.report.c2paNote = c2pa.note;
  }
  return res;
}

function extractFromPng(bytes: Uint8Array): ExtractedColorMetadata {
  const pngChunks: PngPreservedChunks = {};
  let iccProfileName: string | undefined;
  let dpiX: number | undefined;
  let dpiY: number | undefined;

  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readU32BE(bytes, offset);
    const type = asciiString(bytes.subarray(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;

    const data = bytes.subarray(dataStart, dataEnd);
    if (type === 'iCCP') {
      pngChunks.iccpChunkData = new Uint8Array(data);
      const nullIdx = data.indexOf(0);
      if (nullIdx > 0) {
        iccProfileName = asciiString(data.subarray(0, nullIdx));
      }
    } else if (type === 'sRGB') {
      pngChunks.srgbChunkData = new Uint8Array(data);
    } else if (type === 'pHYs' && data.length === 9) {
      pngChunks.physChunkData = new Uint8Array(data);
      const unit = data[8];
      if (unit === 1) {
        const ppmX = readU32BE(data, 0);
        const ppmY = readU32BE(data, 4);
        dpiX = Math.round(ppmX * 0.0254);
        dpiY = Math.round(ppmY * 0.0254);
      }
    } else if (type === 'gAMA') {
      pngChunks.gammaChunkData = new Uint8Array(data);
    } else if (type === 'cHRM') {
      pngChunks.chrmChunkData = new Uint8Array(data);
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  const iccPresent = Boolean(pngChunks.iccpChunkData);
  const srgbPresent = Boolean(pngChunks.srgbChunkData);

  return {
    report: {
      iccProfilePresent: iccPresent,
      iccProfileName,
      srgbIntentPresent: srgbPresent,
      dpiX,
      dpiY,
      colorSpaceDescription: iccPresent
        ? `ICC Profile (${iccProfileName || 'Embedded'})`
        : srgbPresent
          ? 'sRGB (Explicit PNG Intent)'
          : 'sRGB (Implicit PNG)',
    },
    pngChunks,
  };
}

function extractFromJpeg(bytes: Uint8Array): ExtractedColorMetadata {
  const iccParts: Array<{ seq: number; data: Uint8Array }> = [];
  let offset = 2;

  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) break; // SOS or EOI
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }

    const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (segLen < 2 || offset + 2 + segLen > bytes.length) break;

    // APP2 ICC_PROFILE\0
    if (marker === 0xe2 && segLen > 16) {
      const header = asciiString(bytes.subarray(offset + 4, offset + 15));
      if (header === 'ICC_PROFILE' && bytes[offset + 15] === 0) {
        const seq = bytes[offset + 16];
        const data = bytes.subarray(offset + 18, offset + 2 + segLen);
        iccParts.push({ seq, data: new Uint8Array(data) });
      }
    }

    offset += 2 + segLen;
  }

  if (iccParts.length > 0) {
    iccParts.sort((a, b) => a.seq - b.seq);
    const totalLen = iccParts.reduce((s, p) => s + p.data.length, 0);
    const merged = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of iccParts) {
      merged.set(p.data, pos);
      pos += p.data.length;
    }
    return {
      report: {
        iccProfilePresent: true,
        iccProfileName: 'JPEG Embedded ICC',
        iccProfileBytes: merged,
        colorSpaceDescription: 'Embedded JPEG ICC Profile',
      },
      pngChunks: {},
    };
  }

  return {
    report: {
      iccProfilePresent: false,
      colorSpaceDescription: 'sRGB / YCbCr (JPEG)',
    },
    pngChunks: {},
  };
}

function extractFromWebP(bytes: Uint8Array): ExtractedColorMetadata {
  // Check for RIFF...WEBP and ICCP chunk inside VP8X container
  if (bytes.length >= 16 && asciiString(bytes.subarray(0, 4)) === 'RIFF') {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const fourcc = asciiString(bytes.subarray(offset, offset + 4));
      const size =
        (bytes[offset + 4] |
          (bytes[offset + 5] << 8) |
          (bytes[offset + 6] << 16) |
          (bytes[offset + 7] << 24)) >>>
        0;
      const padded = size + (size & 1);
      if (fourcc === 'ICCP' && offset + 8 + size <= bytes.length) {
        const iccBytes = new Uint8Array(bytes.subarray(offset + 8, offset + 8 + size));
        return {
          report: {
            iccProfilePresent: true,
            iccProfileName: 'WebP Embedded ICC',
            iccProfileBytes: iccBytes,
            colorSpaceDescription: 'Embedded WebP ICC Profile',
          },
          pngChunks: {},
        };
      }
      offset += 8 + padded;
    }
  }
  return {
    report: {
      iccProfilePresent: false,
      colorSpaceDescription: 'sRGB (WebP)',
    },
    pngChunks: {},
  };
}

function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  writeU32BE(out, 0, data.length);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  writeU32BE(out, 8 + data.length, crc);
  return out;
}

async function deflateBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    // Stream via Blob + pipeThrough so readable drains concurrently with writable backpressure.
    const compressedStream = new Blob([copy])
      .stream()
      .pipeThrough(new CompressionStream('deflate'));
    const buf = await new Response(compressedStream).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

/**
 * Injects preserved PNG color-profile and DPI chunks (or compressed raw ICC profile from JPEG/WebP)
 * directly after the IHDR chunk of a lossless PNG file, recomputing valid CRC32 checksums.
 */
export async function injectPngColorMetadata(
  pngBytes: Uint8Array,
  extracted: ExtractedColorMetadata
): Promise<Uint8Array> {
  if (!isPngSignature(pngBytes)) return pngBytes;

  const extraChunks: Uint8Array[] = [];

  if (extracted.pngChunks.iccpChunkData) {
    extraChunks.push(buildPngChunk('iCCP', extracted.pngChunks.iccpChunkData));
  } else if (extracted.report.iccProfileBytes) {
    const compressed = await deflateBytes(extracted.report.iccProfileBytes);
    if (compressed) {
      const name = 'LUMAMEND-ICC';
      const payload = new Uint8Array(name.length + 2 + compressed.length);
      for (let i = 0; i < name.length; i++) payload[i] = name.charCodeAt(i);
      payload[name.length] = 0; // null separator
      payload[name.length + 1] = 0; // compression method 0 (zlib)
      payload.set(compressed, name.length + 2);
      extraChunks.push(buildPngChunk('iCCP', payload));
    }
  } else if (extracted.pngChunks.srgbChunkData) {
    extraChunks.push(buildPngChunk('sRGB', extracted.pngChunks.srgbChunkData));
  }

  if (extracted.pngChunks.gammaChunkData) {
    extraChunks.push(buildPngChunk('gAMA', extracted.pngChunks.gammaChunkData));
  }
  if (extracted.pngChunks.chrmChunkData) {
    extraChunks.push(buildPngChunk('cHRM', extracted.pngChunks.chrmChunkData));
  }
  if (extracted.pngChunks.physChunkData) {
    extraChunks.push(buildPngChunk('pHYs', extracted.pngChunks.physChunkData));
  }

  if (extraChunks.length === 0) return pngBytes;

  // Locate end of IHDR chunk and strip any redundant sRGB/gAMA/cHRM/iCCP emitted by canvas
  const parts: Uint8Array[] = [PNG_SIGNATURE];
  let offset = 8;
  let injected = false;
  const skipTypes = new Set(['iCCP', 'sRGB', 'gAMA', 'cHRM', 'pHYs']);

  while (offset + 12 <= pngBytes.length) {
    const len = readU32BE(pngBytes, offset);
    const type = asciiString(pngBytes.subarray(offset + 4, offset + 8));
    const chunkTotal = 12 + len;
    if (offset + chunkTotal > pngBytes.length) break;
    const chunkSlice = pngBytes.subarray(offset, offset + chunkTotal);

    if (type === 'IHDR') {
      parts.push(chunkSlice);
      if (!injected) {
        parts.push(...extraChunks);
        injected = true;
      }
    } else if (!skipTypes.has(type)) {
      parts.push(chunkSlice);
    }

    offset += chunkTotal;
  }

  const totalLen = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}
