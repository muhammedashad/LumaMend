export interface ThirdPartyLicenseEntry {
  id: string;
  name: string;
  category: 'ai-model' | 'runtime' | 'codec';
  license: string;
  authorOrOrg: string;
  commercialUse: boolean;
  localExecutionOnly: boolean;
  notes: string;
  sourceUrl: string;
}

export const THIRD_PARTY_LICENSES: ThirdPartyLicenseEntry[] = [
  {
    id: 'span-x2-ch48',
    name: 'SPAN 2× Super-Resolution (span_x2_ch48.onnx)',
    category: 'ai-model',
    license: 'Apache-2.0',
    authorOrOrg: 'Hongyuan Yu et al. (CVPR 2024 / OpenModelDB)',
    commercialUse: true,
    localExecutionOnly: true,
    notes: 'Official 2× efficient super-resolution ONNX weights (~1.58 MB).',
    sourceUrl: 'https://github.com/hongyuanyu/SPAN',
  },
  {
    id: 'realesr-general-x4v3',
    name: 'Real-ESRGAN General 4× v3 (realesr-general-x4v3.onnx)',
    category: 'ai-model',
    license: 'BSD-3-Clause',
    authorOrOrg: 'Xintao Wang et al. (Tencent ARC Lab)',
    commercialUse: true,
    localExecutionOnly: true,
    notes:
      '4× SRVGGNetCompact ONNX weights (~4.65 MB); symbolic output dim names disambiguated for WebGPU.',
    sourceUrl: 'https://github.com/xinntao/Real-ESRGAN',
  },
  {
    id: 'lama-inpaint',
    name: 'LaMa Neural Inpainting (lama_int4_int8_r4.onnx)',
    category: 'ai-model',
    license: 'Apache-2.0',
    authorOrOrg: 'Samsung Research (SAIC-MD) / CarveKit / ONNX export',
    commercialUse: true,
    localExecutionOnly: true,
    notes: 'Used locally for opaque and outline watermark reconstruction.',
    sourceUrl: 'https://github.com/advimman/lama',
  },
  {
    id: 'onnxruntime-web',
    name: 'ONNX Runtime Web',
    category: 'runtime',
    license: 'MIT',
    authorOrOrg: 'Microsoft Corporation',
    commercialUse: true,
    localExecutionOnly: true,
    notes: 'Executes neural models locally via WebGPU or single-threaded WASM.',
    sourceUrl: 'https://github.com/microsoft/onnxruntime',
  },
  {
    id: 'mediabunny',
    name: 'Mediabunny + Browser WebCodecs',
    category: 'codec',
    license: 'MPL-2.0',
    authorOrOrg: 'Vanilagy & WebCodecs API',
    commercialUse: true,
    localExecutionOnly: true,
    notes:
      'Demuxing/muxing for MP4/MOV/WebM with browser hardware H.264, H.265, AV1, and VP9 (avoids GPL x264/x265 WASM).',
    sourceUrl: 'https://github.com/Vanilagy/mediabunny',
  },
  {
    id: 'jsquash-avif',
    name: '@jsquash/avif (libavif / libaom WASM)',
    category: 'codec',
    license: 'Apache-2.0 / BSD-2-Clause / AOM Patent 1.0',
    authorOrOrg: 'Google Chrome Labs Squoosh / jSquash',
    commercialUse: true,
    localExecutionOnly: true,
    notes: 'Client-side AVIF encoding with alpha transparency preservation.',
    sourceUrl: 'https://github.com/jamsinclair/jSquash',
  },
  {
    id: 'jszip',
    name: 'JSZip',
    category: 'codec',
    license: 'MIT',
    authorOrOrg: 'Stuart Knightley',
    commercialUse: true,
    localExecutionOnly: true,
    notes: 'Client-side multi-file ZIP archive packaging.',
    sourceUrl: 'https://github.com/Stuk/jszip',
  },
];
