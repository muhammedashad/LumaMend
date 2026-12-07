# LumaMend Studio Third-Party Model, Runtime & Codec Licenses

LumaMend Studio verifies both code and model-weight licenses independently before integrating any AI model, runtime, or codec. All media decoding, AI inference, and encoding execute locally in the browser with zero default file uploads.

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

## Runtimes, Document & Media Encoders

4. **ONNX Runtime Web (`onnxruntime-web`)** — **MIT License**
5. **`@huggingface/transformers`** — **Apache License 2.0** (on-demand Hugging Face vision & Whisper models: `Xenova/modnet` Apache-2.0, `onnx-community/BiRefNet_lite-ONNX` MIT, `onnx-community/depth-anything-v2-small` Apache-2.0, `Xenova/detr-resnet-50-panoptic` Apache-2.0, `Xenova/whisper-tiny.en` Apache-2.0 / MIT weights)
6. **`tesseract.js`** — **Apache License 2.0** (client-side WASM LSTM OCR engine)
7. **`pdf-lib`** — **MIT License** (pure-JS client-side PDF generation)
8. **`pdfjs-dist`** — **Apache License 2.0** (Mozilla PDF.js canvas page rendering)
9. **Mediabunny (`mediabunny`)** — **Mozilla Public License 2.0 (MPL-2.0)** + Browser native WebCodecs API
10. **`@mediabunny/mp3-encoder`** — **Mozilla Public License 2.0 (MPL-2.0)** (LAME MP3 encoder WASM build wrapper)
11. **`@jsquash/avif` (`libavif` / `libaom` WASM)** — **Apache License 2.0** (wrapper), **BSD-2-Clause** (`libavif`), **BSD-2-Clause + AOM Patent License 1.0** (`libaom`)
12. **`gifenc`** — **MIT License** (GIF89a LZW quantization & frame encoder)
13. **`utif` (`UTIF.js`)** — **MIT License** (TIFF image decoder)
14. **`upng-js`** — **MIT License** (PNG / APNG encoder & quantization)
15. **`exifr`** — **MIT License** (Client-side EXIF / XMP / ICC metadata parser)
16. **`jszip`** — **MIT License**
