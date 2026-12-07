# LumaMend Third-Party Model, Runtime & Codec Licenses

LumaMend verifies both code and model-weight licenses independently before bundling any AI model, runtime, or encoder. All media decoding, AI inference, and encoding run locally in the browser with zero third-party uploads.

## AI Models

1. **SPAN 2× Super-Resolution (`public/models/span_x2_ch48.onnx`)**
   - Upstream Authors: Hongyuan Yu et al. (`hongyuanyu/SPAN`, CVPR 2024 / OpenModelDB `spanx2_ch48`)
   - Model Weights License: **Apache License 2.0**
   - Permissions: Commercial use, modification, distribution permitted.

2. **Real-ESRGAN General 4× v3 (`public/models/realesr-general-x4v3.onnx`)**
   - Upstream Authors: Xintao Wang et al. (`xinntao/Real-ESRGAN` / Tencent ARC Lab)
   - Model Weights License: **BSD-3-Clause License**
   - Modification Notice: Output symbolic dimension strings `height`/`width` in the ONNX `ValueInfoProto` were disambiguated to `out_ht`/`out_w` for ONNX Runtime Web WebGPU buffer-reuse compatibility.

3. **LaMa Neural Inpainting (`public/models/lama_int4_int8_r4.onnx`)**
   - Upstream: Samsung Research (SAIC-MD) LaMa
   - Model Weights License: **Apache License 2.0**

## Runtimes & Media Encoders

4. **ONNX Runtime Web (`onnxruntime-web`)** — **MIT License**
5. **Mediabunny (`mediabunny`)** — **Mozilla Public License 2.0 (MPL-2.0)** + Browser native WebCodecs API (avoids bundling GPL `libx264`/`libx265` FFmpeg WASM builds)
6. **`@jsquash/avif` (`libavif` / `libaom` WASM)** — **Apache License 2.0** (wrapper), **BSD-2-Clause** (`libavif`), **BSD-2-Clause + AOM Patent License 1.0** (`libaom`)
7. **`jszip`** — **MIT License**
