export type WatermarkVariantId =
  | 'auto'
  | 'flow-omni-sparkle-48'
  | 'flow-omni-sparkle-96'
  | 'flow-omni-video-sparkle'
  | 'flow-omni-flash-compact'
  | 'flow-veo-wordmark'
  | 'gemini-sparkle'
  | 'gemini-video-sparkle'
  | 'custom-calibrated';

export type ConcreteWatermarkVariantId = Exclude<WatermarkVariantId, 'auto'>;

export type WatermarkAnchorCorner =
  | 'bottom-right'
  | 'bottom-left'
  | 'top-right'
  | 'top-left'
  | 'custom';

export type ColorBlendingSpace = 'srgb' | 'linear';

export type ReconstructionQualityMode = 'standard' | 'high' | 'maximum';

export type BackgroundSurfaceType =
  | 'auto'
  | 'water'
  | 'sand'
  | 'sky'
  | 'architecture'
  | 'general';

export interface ManualBrushMaskData {
  width: number;
  height: number;
  /** Non-zero marks pixels manually added to the reconstruction mask */
  addMask: Uint8Array;
  /** Non-zero marks pixels manually excluded from the reconstruction mask */
  eraseMask: Uint8Array;
}

export interface WatermarkMaskLayers {
  region: WatermarkRegion;
  mainMask: Float32Array;
  aaEdgeMask: Float32Array;
  safetyMask: Float32Array;
  combinedBinary: Uint8Array;
  combinedSoft: Float32Array;
  alphaMap: Float32Array;
  logoR: Float32Array;
  logoG: Float32Array;
  logoB: Float32Array;
  detectionMode: 'translucent-alpha' | 'bipolar-outline' | 'opaque-stamp';
}

export interface QualityControlReport {
  residualDarkPixels: number;
  residualBrightPixels: number;
  edgeAnomalyScore: number;
  luminanceDiff: number;
  colorDiff: number;
  textureDiscontinuity: number;
  haloScore: number;
  passed: boolean;
  warnings: string[];
}

export interface WatermarkMaskData {
  width: number;
  height: number;
  /** Per-pixel alpha in [0, 1], length = width * height */
  alpha: Float32Array;
  /** Per-pixel logo color R in [0, 255] */
  logoR: Float32Array;
  /** Per-pixel logo color G in [0, 255] */
  logoG: Float32Array;
  /** Per-pixel logo color B in [0, 255] */
  logoB: Float32Array;
}

export interface WatermarkRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WatermarkCalibration {
  variantId: WatermarkVariantId;
  anchor: WatermarkAnchorCorner;
  /** Offset in pixels relative to auto-detected or default corner origin */
  offsetX: number;
  offsetY: number;
  /** Uniform scale multiplier around profile baseline (0.5 - 2.0) */
  scale: number;
  /** Alpha multiplier applied to profile mask (0.25 - 1.8) */
  alphaGain: number;
  /** Maximum alpha clamp to prevent division-by-zero noise amplification (0.7 - 0.97) */
  maxAlphaClamp: number;
  /** Optional subtle codec-edge de-ringing along transition pixels only (0 = pure math) */
  edgeDeringing: number;
  /** Blending space used by reverse-alpha equation */
  blendingSpace: ColorBlendingSpace;
  /** Manual pixel override ROI when anchor === 'custom' */
  customRegion?: WatermarkRegion;
  /** Optional force-apply flag when auto-detection confidence is low */
  forceApply?: boolean;
  /** V2 reconstruction quality tier */
  reconstructionQuality?: ReconstructionQualityMode;
  /** Boundary edge & stroke cleanup intensity (0 - 100) */
  edgeRemoval?: number;
  /** Post-inpaint texture, lighting & grain harmonization intensity (0 - 100) */
  textureMatching?: number;
  /** Extra outward mask expansion in pixels (0 - 6) */
  maskExpansion?: number;
  /** Explicit surface guidance or automatic background classification */
  backgroundType?: BackgroundSurfaceType;
  /** Optional user-painted full-image brush mask override */
  manualBrushMask?: ManualBrushMaskData;
  /** UI overlay visualization toggle for the 3-layer reconstruction mask */
  showMaskOverlay?: boolean;
}

export type DetectionStatus =
  | 'detected-validated'
  | 'uncertain-calibration-recommended'
  | 'unsupported-or-not-found';

export interface DetectionCandidate {
  variantId: ConcreteWatermarkVariantId;
  variantName: string;
  region: WatermarkRegion;
  scale: number;
  estimatedAlphaGain: number;
  gradientCorrelation: number;
  energyReductionRatio: number;
  confidence: number;
  corner: WatermarkAnchorCorner;
}

export interface WatermarkDetectionResult {
  status: DetectionStatus;
  selectedVariant: ConcreteWatermarkVariantId;
  selectedVariantName: string;
  region: WatermarkRegion;
  scale: number;
  recommendedAlphaGain: number;
  confidence: number;
  gradientCorrelation: number;
  energyReductionRatio: number;
  clippedPixelRatio: number;
  reason: string;
  candidates: DetectionCandidate[];
  /** Optional empirical mask refined from multi-frame temporal estimation */
  empiricalMask?: WatermarkMaskData;
  /** V2 classification distinguishing semi-transparent alpha vs dark/bright residual outline */
  detectionMode?: 'translucent-alpha' | 'bipolar-outline' | 'opaque-stamp';
  /** Auto-classified surface surrounding the detected region */
  inferredSurface?: Exclude<BackgroundSurfaceType, 'auto'>;
  /** Optional fitted subpixel contour geometry for residual outline masks */
  fittedShape?: {
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    qScale: number;
    rpRatio: number;
  };
}

export interface ReconstructionMetrics {
  totalPixels: number;
  modifiedPixels: number;
  preservedOutsidePixels: number;
  outsidePreservationRate: number;
  preBoundaryEdgeEnergy: number;
  postBoundaryEdgeEnergy: number;
  residualReductionPercent: number;
  maxChannelDeltaInsideRoi: number;
  validatedRecovery: boolean;
  warnings: string[];
  synthesizedOpaquePixels?: number;
  haloRepairedPixels?: number;
  interiorToneShift?: number;
  boundaryContinuityScore?: number;
  methodUsed?:
    | 'reverse-alpha'
    | 'lama-webgpu'
    | 'lama-wasm'
    | 'hybrid-lama-webgpu'
    | 'hybrid-lama-wasm'
    | 'hybrid-exemplar';
  inferredSurface?: Exclude<BackgroundSurfaceType, 'auto'>;
  inferenceTimeMs?: number;
  qcReport?: QualityControlReport;
}

export interface WatermarkPatternProfile {
  id: ConcreteWatermarkVariantId;
  name: string;
  shortName: string;
  family: 'omni' | 'omni-flash' | 'veo' | 'gemini' | 'custom';
  description: string;
  defaultWidth: number;
  defaultHeight: number;
  defaultMarginX: number;
  defaultMarginY: number;
  baseAlpha: number;
  shadowAlpha: number;
  qScale?: number;
  rpRatio?: number;
  aaWidth?: number;
  supportedCorners: WatermarkAnchorCorner[];
  buildMask: (width: number, height: number) => WatermarkMaskData;
  recommendedForSize?: (mediaWidth: number, mediaHeight: number) => number;
}

export interface WatermarkRegistryMetadata {
  profileId: ConcreteWatermarkVariantId;
  profileName: string;
  supportedMedia: 'image' | 'video' | 'image & video';
  patternDefinition: string;
  detectionMethod: string;
  expectedSizeRange: string;
  maskRefinementMethod: string;
  confidenceThreshold: number;
  reconstructionStrategy: string;
  regressionTestRefs: string[];
  verifiedStatus: 'verified-real-asset' | 'verified-synthetic' | 'prospective-awaiting-fixture';
}

export interface ColorMetadataReport {
  iccProfilePresent: boolean;
  iccProfileName?: string;
  iccProfileBytes?: Uint8Array;
  srgbIntentPresent?: boolean;
  dpiX?: number;
  dpiY?: number;
  colorSpaceDescription: string;
  c2paPresent?: boolean;
  c2paNote?: string;
}
