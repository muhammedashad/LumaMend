# LUMAMEND — Media Cleanup Studio

**Clean Frames. Preserve the Original.**

LUMAMEND is an independent, 100% client-side browser application created and developed by **Muhammed Ashad K** for removing supported visible Google Flow Omni, Omni Flash, and Veo watermarks from user-owned or authorized images and videos without reducing dimensions, cropping, or uploading files to external servers.

---

## Key Capabilities

- **Original Resolution & Aspect Ratio**: Every image (`PNG`, `JPG`, `JPEG`, `WebP`) and video (`MP4`, `MOV`, `WebM`) is decoded and processed strictly at native source dimensions and original timing/FPS.
- **Hybrid V2 Watermark Reconstruction Engine**:
  - **Method A (Reverse Alpha Math)**: Subpixel continuous unblending for translucent sparkles and wordmarks (`Background = (Composite - Alpha × Logo) / (1 - Alpha)`).
  - **Method B (Structure-Aware LaMa ONNX)**: Local WebGPU-accelerated / WASM-fallback LaMa neural inpainting via `/models/lama_int4_int8_r4.onnx` and `/ort/*` for outline halos, opaque marks, and custom brush strokes.
  - **Method C (Surface & Temporal Harmonization)**: Surrounding background texture classification, YCbCr boundary continuity repair, and scene-cut-gated Lucas-Kanade optical flow stabilization for video.
- **Pre-Download Export Metadata Validation** (`src/engine/exportValidation.ts`):
  - **Images**: Validates non-empty Blob, MIME type, image decodability, exact width/height, aspect ratio, bit-exact outside pixel preservation (`PNG Lossless`), and ROI modification before enabling download.
  - **Videos**: Flushes WebCodecs decoder/encoder pipelines, validates finalized MP4/WebM container, decodability, exact resolution, FPS, stream duration, monotonic packet timestamps, audio stream sync, and player readiness before enabling download.
- **Clearly Distinguished Export Options**:
  - **Image**: `PNG Lossless` (bit-exact outside ROI + ICC color metadata) vs. `Original Format` (matching `.webp` / `.jpg` / `.png`, with explicit lossy warnings when applicable).
  - **Video**: `Lossless (If Supported)` (VP9/AV1 Q=0 when supported by WebCodecs) vs. `High-Quality Master` (high-bitrate profile `>= 1.4×` source with direct compatible audio stream copy). Lossy exports are never mislabeled as lossless.
- **Full Timeline Video Frame Inspection**: Real-time split-screen **Play All Frames**, pause/step (`-1 / +1 Frame`), speed toggle (`0.5×`/`1×`), scrubber, and synced before/after video playback.
- **SEO & Static Prerendering**: Route-specific `<title>`, meta description, canonical URLs, Open Graph/Twitter cards, `SoftwareApplication` JSON-LD, `/sitemap.xml`, `/robots.txt`, and static HTML prerendering for public documentation pages (`/features`, `/how-it-works`, `/image-cleanup-guide`, `/video-cleanup-guide`, `/privacy-policy`, `/faq`, `/contact`).

---

## Project Architecture

```text
c:\LumaMend
├── index.html                  # Primary HTML template & baseline SEO/JSON-LD metadata
├── vercel.json                 # Vercel Vite framework config, WASM/model headers, and SPA rewrites
├── .env.example                # Optional site origin & model URL configuration
├── scripts/
│   └── prerender.mjs           # Post-build static HTML prerenderer + sitemap.xml & robots.txt generator
├── public/
│   ├── lumamend-mark.svg       # Brand vector mark / favicon
│   ├── models/                 # Static LaMa ONNX weights (lama_int4_int8_r4.onnx)
│   ├── ort/                    # ONNX Runtime Web WASM & MJS binaries
│   ├── robots.txt
│   └── sitemap.xml
└── src/
    ├── App.tsx                 # URL router, lazy studio mounting, SEO metadata sync, layout & footer
    ├── main.tsx                # Hydrates prerendered public routes cleanly & mounts SPA studios
    ├── entry-server.tsx        # SSR entrypoint for scripts/prerender.mjs
    ├── seo/routes.ts           # Route table & per-page SEO definitions
    ├── views/                  # HomeDashboard, ImageCleanerView, VideoCleanerView, BatchCleanupView, SettingsView, PublicContentView
    ├── components/studio/      # BeforeAfterViewer, CalibrationPanel, QualityInspectionPanel, Dropzone, WorkflowStateBanner
    ├── engine/                 # reverseAlpha, maskDetector, harmonizer, hybridPipeline, imagePipeline, videoPipeline, videoTemporal, exportValidation, pngMetadata, profiles, lamaInpainter
    └── workers/                # inpaint.worker.ts (ONNX WebGPU/WASM) & videoProcessor.worker.ts (Mediabunny + WebCodecs)
```

---

## Requirements

- **Node.js** `20+` and **npm**
- **Browser** (for full local processing): Modern desktop Chromium browser (`Chrome 94+`, `Edge 94+`) with WebCodecs (`VideoDecoder` / `VideoEncoder`) and `OffscreenCanvas`. Hardware `WebGPU` accelerates optional neural LaMa inference; `WASM` CPU fallback runs automatically when WebGPU is unavailable.

---

## Local Development

Install dependencies:

```bash
npm install
```

Start the development server:

```bash
npm run dev
```

Run tests, typechecks, and linting:

```bash
npm run lint
npx tsc -p tsconfig.app.json --noEmit
npm test
```

---

## Production Build & Preview

Build the production client bundle, SSR prerendered HTML routes, `sitemap.xml`, and `robots.txt`:

```bash
npm run build
```

Preview the production build locally:

```bash
npm run preview
```

---

## Environment Variables

Copy `.env.example` to `.env` (or configure directly inside Vercel Project Settings):

| Variable | Description | Default |
| --- | --- | --- |
| `VITE_SITE_URL` | Canonical production URL used for `<link rel="canonical">`, Open Graph URLs, `sitemap.xml`, and `robots.txt` during build | `https://lumamend.vercel.app` |
| `VITE_LAMA_MODEL_URL` | Optional custom URL/CDN path for LaMa ONNX model weights | `/models/lama_int4_int8_r4.onnx` |

---

## Vercel Deployment Instructions

LUMAMEND runs entirely inside the user's browser and deploys cleanly as a static Vite application with `vercel.json` included:

- **Framework Preset**: `Vite`
- **Install Command**: `npm install`
- **Build Command**: `npm run build`
- **Output Directory**: `dist`

### Deploying via Vercel Dashboard (GitHub Integration)
1. Push this repository (`src/`, `public/`, `scripts/`, `index.html`, `package.json`, `vite.config.ts`, `vercel.json`, `.env.example`, `README.md`) to GitHub. Note that `node_modules/`, `dist/`, `.env`, and `test-assets/` are excluded via `.gitignore`.
2. Import the repository in [Vercel](https://vercel.com/new).
3. Add `VITE_SITE_URL` under **Environment Variables** once your domain or `.vercel.app` URL is assigned and trigger a build so canonical URLs and `sitemap.xml` match your exact live domain.

### Deploying via Vercel CLI
```bash
npm install -g vercel
vercel login
vercel --prod
```

---

## Privacy & Known Limitations

- **Zero Media Uploads**: Images and videos never leave the browser. Only static runtime assets (`/ort/*`, `/models/*`) and optional Google Fonts stylesheets are fetched by the client.
- **WebCodecs Codec Support**: Bit-exact lossless video compression requires WebCodecs encoder support such as `VP9` or `AV1` `Q=0` in `.webm`; standard `.mp4` (`H.264/AVC`) exports use a high-bitrate visually lossless profile and are explicitly labeled as re-encodes.
- **Large Video Files**: High-resolution multi-minute videos rely on client RAM and browser hardware video encoders.
- **Authorized Media Only**: Designed exclusively for visible watermarks on user-owned or authorized media. Forensic watermarks (such as SynthID) are preserved untouched.

---

## Ownership

**LUMAMEND**  
© 2026 LUMAMEND. All Rights Reserved.  
Created & Developed by **Muhammed Ashad K**.
