export type ConversionMode =
  | 'natural'
  | 'ai_intelligent'
  | 'studio_wide'
  | 'cinematic'
  | 'music_production';

export type MasteringPreset = 'natural_stereo' | 'studio_stereo' | 'cinematic_wide';

export type OutputFormat =
  | 'wav_16'
  | 'wav_24'
  | 'wav_32f'
  | 'mp3_128'
  | 'mp3_192'
  | 'mp3_256'
  | 'mp3_320'
  | 'flac'
  | 'aac'
  | 'm4a';

export type SampleRateOption = 44100 | 48000 | 88200 | 96000;

export type QualityEngineMode = 'fast_dsp' | 'studio_precision' | 'ai_hybrid';

export type StemId =
  | 'vocals'
  | 'vocalist_1'
  | 'vocalist_2'
  | 'backing_vocals'
  | 'tabla'
  | 'drums'
  | 'bass'
  | 'guitar'
  | 'electric_guitar'
  | 'piano'
  | 'flute'
  | 'violin'
  | 'other';

export type VocalRoutingMode = 'auto' | 'solo' | 'duet';
export type VocalTimelineBin = 'v1' | 'v2' | 'both' | 'none';
export type VocalSegmentRole = 'v1' | 'v2' | 'both' | 'instrumental';
export type PlannedChannelZone = 'left' | 'right' | 'center' | 'wide';

export interface VocalCueSegment {
  id: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  role: VocalSegmentRole;
  targetChannel: PlannedChannelZone;
  avgPitchHz: number;
  confidence: number; // 0 to 88 honest DSP cap
}

export interface InstrumentTimeRange {
  startSec: number;
  endSec: number;
}

export interface InstrumentCueSpan {
  stemId: StemId;
  name: string;
  role: StemChannel['role'];
  targetChannel: 'left' | 'right' | 'center';
  defaultPan: number;
  activePct: number;
  totalActiveSec: number;
  ranges: InstrumentTimeRange[];
}

export interface SongRoutingPlan {
  version: number;
  durationSec: number;
  detectedType: 'solo' | 'duet';
  confidence: number; // 0 to 88 honest DSP cap
  vocalist1Hz: number;
  vocalist2Hz: number;
  pitchGapSemitones: number;
  crossfadeMs: number;
  plannedTransitions: number;
  suppressedFlickers: number;
  vocalSegments: VocalCueSegment[];
  instrumentSpans: InstrumentCueSpan[];
  scannedAt: string;
}

export interface VocalRoutingConfig {
  mode: VocalRoutingMode;
  separationWidth: number; // 0 to 100 (%)
  swapLeftRight: boolean;
  centerBlendOverlaps: boolean;
}

export interface VocalRoutingAnalysis {
  detectedType: 'solo' | 'duet';
  confidence: number; // 0 to 88 honest DSP cap
  detectionNote: string;
  method: string;
  vocalist1Hz: number;
  vocalist2Hz: number;
  pitchGapSemitones: number;
  vocalist1SharePct: number;
  vocalist2SharePct: number;
  overlapPct: number;
  centerBlendApplied: boolean;
  timeline: VocalTimelineBin[];
  songPlan?: SongRoutingPlan;
}

export const DEFAULT_VOCAL_ROUTING: VocalRoutingConfig = {
  mode: 'auto',
  separationWidth: 92,
  swapLeftRight: false,
  centerBlendOverlaps: true,
};

export interface StemChannel {
  id: StemId;
  name: string;
  customName?: string;
  role: 'vocal' | 'percussion' | 'bass' | 'melodic' | 'accompaniment';
  confidence: number; // 0 to 100 measured separation confidence
  detected: boolean;
  confidenceNote: string;
  audioUrl: string;
  waveformPeaks: number[];
  // Independent stem mixer & spatial controls
  pan: number; // -100 (Extreme Left) to 0 (Centre) to +100 (Extreme Right)
  volume: number; // 0 to 150 (%)
  gainDb: number; // -12 to +12 dB
  stereoWidth: number; // 0 to 200 (%)
  eqLowDb: number; // -12 to +12 dB
  eqMidDb: number; // -12 to +12 dB
  eqHighDb: number; // -12 to +12 dB
  reverb: number; // 0 to 100 (%)
  delayMs: number; // 0 to 120 ms
  noiseReduction: number; // 0 to 100 (%)
  enhancement: number; // 0 to 100 (%)
  mute: boolean;
  solo: boolean;
  phaseInvert: boolean;
  replaced?: boolean;
}

export interface AiModelOption {
  id: string;
  name: string;
  version: string;
  architecture: string;
  stemsSupported: string[];
  deviceSupport: string;
  availableLocally: boolean;
  statusNote: string;
}

export interface ProcessingProfile {
  mode: ConversionMode;
  masteringPreset: MasteringPreset;
  selectedModelId: string;
  stereoWidth: number; // 0 to 200 (%)
  balance: number; // -50 to +50 (L to R)
  vocalCenter: number; // 0 to 100 (%)
  bassEnhancement: number; // -12 to +12 (dB)
  trebleEnhancement: number; // -12 to +12 (dB)
  noiseReduction: number; // 0 to 100 (%)
  hissHumRemoval: boolean;
  humFrequency: 50 | 60;
  clickPopReduction: number; // 0 to 100 (%)
  lowFreqCleanup: boolean;
  highFreqClarity: number; // 0 to 100 (%)
  distortionGuard: boolean;
  reverb: number; // 0 to 100 (%)
  stereoAmbience: number; // 0 to 100 (%)
  eqBands: number[]; // 10 bands: 31..16k Hz (-12 to +12 dB)
  compressionIntensity: number; // 0 to 100 (%)
  outputLoudness: number; // -23 to -9 LUFS
  loudnessNormEnabled: boolean;
  qualityMode: QualityEngineMode;
}

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_LABELS = ['31Hz', '62Hz', '125Hz', '250Hz', '500Hz', '1kHz', '2kHz', '4kHz', '8kHz', '16kHz'] as const;

export const DEFAULT_PROFILE: ProcessingProfile = {
  mode: 'ai_intelligent',
  masteringPreset: 'studio_stereo',
  selectedModelId: 'hybrid_spectral_dsp',
  stereoWidth: 115,
  balance: 0,
  vocalCenter: 85,
  bassEnhancement: 1.5,
  trebleEnhancement: 1.5,
  noiseReduction: 25,
  hissHumRemoval: true,
  humFrequency: 50,
  clickPopReduction: 15,
  lowFreqCleanup: true,
  highFreqClarity: 30,
  distortionGuard: true,
  reverb: 18,
  stereoAmbience: 32,
  eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  compressionIntensity: 30,
  outputLoudness: -14,
  loudnessNormEnabled: true,
  qualityMode: 'ai_hybrid',
};

export const MASTERING_PRESETS: Record<
  MasteringPreset,
  { name: string; description: string; patch: Partial<ProcessingProfile> }
> = {
  natural_stereo: {
    name: 'Natural Stereo',
    description: 'Minimal coloration, tight centered vocal, gentle room width, transparent dynamics.',
    patch: {
      masteringPreset: 'natural_stereo',
      mode: 'natural',
      stereoWidth: 90,
      vocalCenter: 92,
      reverb: 8,
      stereoAmbience: 16,
      bassEnhancement: 0.5,
      trebleEnhancement: 0.5,
      compressionIntensity: 18,
      outputLoudness: -16,
    },
  },
  studio_stereo: {
    name: 'Studio Stereo',
    description: 'Balanced separation across L/R soundstage with crisp clarity and controlled low-end punch.',
    patch: {
      masteringPreset: 'studio_stereo',
      mode: 'ai_intelligent',
      stereoWidth: 115,
      vocalCenter: 85,
      reverb: 18,
      stereoAmbience: 32,
      bassEnhancement: 1.5,
      trebleEnhancement: 1.5,
      compressionIntensity: 30,
      outputLoudness: -14,
    },
  },
  cinematic_wide: {
    name: 'Cinematic Wide Stereo',
    description: 'Expansive spatial ambience and deep acoustic width while keeping lead vocals intelligible.',
    patch: {
      masteringPreset: 'cinematic_wide',
      mode: 'cinematic',
      stereoWidth: 145,
      vocalCenter: 82,
      reverb: 38,
      stereoAmbience: 58,
      bassEnhancement: 2.0,
      trebleEnhancement: 1.0,
      compressionIntensity: 26,
      outputLoudness: -14,
    },
  },
};

export const MODE_DESCRIPTIONS: Record<
  ConversionMode,
  {
    code: string;
    name: string;
    summary: string;
    dspMechanism: string;
    defaults: Partial<ProcessingProfile>;
  }
> = {
  natural: {
    code: 'Mode A',
    name: 'Natural Stereo',
    summary: 'Subtle natural stereo width while strictly preserving original tonal character and centered vocals.',
    dspMechanism: 'Complementary phase dispersion above 350 Hz with strict mono bass and zero artificial reverb coloration.',
    defaults: {
      mode: 'natural',
      stereoWidth: 85,
      vocalCenter: 90,
      reverb: 8,
      stereoAmbience: 18,
      bassEnhancement: 0.5,
      trebleEnhancement: 0.5,
      compressionIntensity: 20,
    },
  },
  ai_intelligent: {
    code: 'Mode B',
    name: 'AI Intelligent Stereo',
    summary: 'Multi-stem separation and spatial placement across vocals, tabla/drums, bass, guitars, piano, and wind/strings.',
    dspMechanism: 'Sub-120 Hz mono anchor, centered lead vocals, and panned harmonic/percussive stems with correlation guard.',
    defaults: {
      mode: 'ai_intelligent',
      stereoWidth: 115,
      vocalCenter: 85,
      reverb: 18,
      stereoAmbience: 32,
      bassEnhancement: 1.5,
      trebleEnhancement: 1.5,
      compressionIntensity: 30,
    },
  },
  studio_wide: {
    code: 'Mode C',
    name: 'Studio Wide Stereo',
    summary: 'Broad, enveloping stereo soundstage using comb-compensated decorrelation and mono-safe Mid/Side expansion.',
    dspMechanism: 'Lauridsen-Schroeder complementary filterbank with sub-10 ms Haas micro-offset and phase correlation guard.',
    defaults: {
      mode: 'studio_wide',
      stereoWidth: 155,
      vocalCenter: 70,
      reverb: 22,
      stereoAmbience: 45,
      bassEnhancement: 1.0,
      trebleEnhancement: 2.0,
      compressionIntensity: 35,
    },
  },
  cinematic: {
    code: 'Mode D',
    name: 'Cinematic Stereo',
    summary: 'Spacious hall depth and ambient spatial immersion with crisp, anchored vocal intelligibility.',
    dspMechanism: 'Multi-tap diffused early reflections and velvet-noise room tail around a dry, phase-locked center bus.',
    defaults: {
      mode: 'cinematic',
      stereoWidth: 135,
      vocalCenter: 85,
      reverb: 45,
      stereoAmbience: 65,
      bassEnhancement: 2.5,
      trebleEnhancement: 1.0,
      compressionIntensity: 28,
    },
  },
  music_production: {
    code: 'Mode E',
    name: 'Music Production Stereo',
    summary: 'Balanced mastering chain with tight low-end punch, centered lead vocal, and wide upper-harmonic sheen.',
    dspMechanism: 'Frequency-dependent Mid/Side mastering matrix with warm bass shelf, airy high shelf, and gentle bus glue.',
    defaults: {
      mode: 'music_production',
      stereoWidth: 125,
      vocalCenter: 84,
      reverb: 16,
      stereoAmbience: 35,
      bassEnhancement: 2.5,
      trebleEnhancement: 2.5,
      compressionIntensity: 42,
    },
  },
};

export const BOLLYWOOD_DEFAULT_ROUTING: Record<
  StemId,
  { name: string; role: StemChannel['role']; pan: number; width: number }
> = {
  vocals: { name: 'Main Vocals', role: 'vocal', pan: 0, width: 20 },
  vocalist_1: { name: 'Vocalist 1 (Lower)', role: 'vocal', pan: -92, width: 20 },
  vocalist_2: { name: 'Vocalist 2 (Higher)', role: 'vocal', pan: 92, width: 20 },
  backing_vocals: { name: 'Backing Vocals', role: 'vocal', pan: -45, width: 90 },
  tabla: { name: 'Tabla', role: 'percussion', pan: -90, width: 55 },
  drums: { name: 'Drum Kit', role: 'percussion', pan: 78, width: 70 },
  bass: { name: 'Bass Guitar', role: 'bass', pan: 0, width: 0 },
  guitar: { name: 'Acoustic Guitar', role: 'melodic', pan: 90, width: 70 },
  electric_guitar: { name: 'Electric Guitar', role: 'melodic', pan: 82, width: 75 },
  piano: { name: 'Piano / Keyboard', role: 'melodic', pan: 0, width: 115 },
  flute: { name: 'Flute', role: 'melodic', pan: 88, width: 65 },
  violin: { name: 'Violin / Strings', role: 'melodic', pan: -80, width: 85 },
  other: { name: 'Background Instruments', role: 'accompaniment', pan: 60, width: 100 },
};

export interface AudioAnalysis {
  fileId: string;
  fileName: string;
  fileSize: number;
  format: string;
  codec: string;
  duration: number;
  sampleRate: number;
  bitDepth: number | null;
  bitrate: number | null;
  channels: number;
  channelLayout: string;
  channelClassification: 'True Mono' | 'Dual-Mono (Identical L/R)' | 'Stereo';
  peakDb: number;
  rmsDb: number;
  integratedLufs: number;
  lra: number;
  truePeakDb: number;
  noiseFloorDb: number;
  clippingDetected: boolean;
  clippedSamples: number;
  stereoCorrelation: number;
  recommendedMode: ConversionMode;
  recommendedReason: string;
  recommendedProfile: ProcessingProfile;
  waveformPeaks: {
    left: number[];
    right: number[];
  };
  previewUrl: string;
  isSample?: boolean;
  stems?: StemChannel[];
  separationModelUsed?: string;
}

export interface QualityValidationReport {
  passed: boolean;
  leftRmsDb: number;
  rightRmsDb: number;
  leftPeakDb: number;
  rightPeakDb: number;
  channelBalanceDiffDb: number;
  integratedLufs: number;
  phaseCorrelation: number;
  clippingDetected: boolean;
  silenceOrDropoutDetected: boolean;
  sampleRateConsistent: boolean;
  averageStemConfidence: number;
  warnings: string[];
  disclaimer: string;
}

export interface SampleTrackInfo {
  id: string;
  title: string;
  category: string;
  description: string;
  fileName: string;
  durationHint: string;
}

export interface AiMasteringAdvice {
  recommendedMode: ConversionMode;
  programType: string;
  rationale: string;
  warnings: string[];
  suggestedAdjustments: Partial<ProcessingProfile>;
  masteringNotes: string;
}

export type ExportTargetType = 'stereo_mix' | 'left_only' | 'right_only' | 'stem';

export interface ExportConfig {
  format: OutputFormat;
  sampleRate: SampleRateOption;
  outputFolderLabel: string;
  fileNameSuffix: string;
  exportTarget?: ExportTargetType;
  targetStemId?: StemId;
}

export interface SavedMixingPreset {
  id: string;
  name: string;
  createdAt: string;
  profile: ProcessingProfile;
  stemRouting: Array<{
    id: StemId;
    customName?: string;
    pan: number;
    volume: number;
    gainDb: number;
    stereoWidth: number;
    mute: boolean;
    phaseInvert: boolean;
  }>;
}

export interface StudioProjectFile {
  version: string;
  projectName: string;
  savedAt: string;
  fileId: string;
  fileName: string;
  modelId: string;
  profile: ProcessingProfile;
  stems: StemChannel[];
  vocalRouting?: VocalRoutingConfig;
  exportConfig: ExportConfig;
}

export interface BatchQueueItem {
  id: string;
  fileId?: string;
  file?: File;
  fileName: string;
  fileSize: number;
  status: 'queued' | 'analyzing' | 'processing' | 'paused' | 'cancelled' | 'completed' | 'error';
  progress: number;
  analysis?: AudioAnalysis;
  profile: ProcessingProfile;
  useCustomProfile: boolean;
  exportConfig: ExportConfig;
  downloadUrl?: string;
  outputFileName?: string;
  error?: string;
}

export interface HistoryProjectEntry {
  id: string;
  fileName: string;
  mode: ConversionMode;
  outputFormat: OutputFormat;
  sampleRate: SampleRateOption;
  channelsBefore: string;
  lufsTarget: number;
  processedAt: string;
  duration: number;
}
