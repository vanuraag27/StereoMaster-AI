import type {
  InstrumentCueSpan,
  InstrumentTimeRange,
  PlannedChannelZone,
  SongRoutingPlan,
  StemId,
  VocalCueSegment,
  VocalSegmentRole,
} from '../src/types/audio.ts';
import { BOLLYWOOD_DEFAULT_ROUTING } from '../src/types/audio.ts';

export const SONG_PLAN_VERSION = 2;

export interface SongScanFeatures {
  totalFrames: number;
  hopSec: number;
  durationSec: number;
  rmsBand: Float32Array;
  flatness: Float32Array;
  f0Raw: Float32Array;
  salience: Float32Array;
  secondF0: Float32Array;
  secondSalience: Float32Array;
  harmRatio: Float32Array;
  centroidHz: Float32Array;
  brightRatio: Float32Array;
  vocalCoreRatio?: Float32Array;
  mode: 'full_mix' | 'isolated_vocal';
}

export interface SongPlanBuildResult {
  plan: SongRoutingPlan;
  /** Smooth, cue-locked vocal activity [0..1] for every scan frame (zero mid-syllable dropout) */
  vadPlan: Float32Array;
  /** Octave-corrected, singer-register-guided F0 (Hz) for every scan frame */
  f0Guided: Float32Array;
  /** Frame-level raw smoothed vocal probability [0..1] */
  vocalProb: Float32Array;
  /** Share of active vocal time assigned to V1 / V2 / Overlap (summing to 100 when vocals exist) */
  vocalist1SharePct: number;
  vocalist2SharePct: number;
  overlapPct: number;
  detectionNote: string;
}

export interface GainRamp {
  startSec: number;
  endSec: number;
  fromW1: number;
  toW1: number;
  fromOv: number;
  toOv: number;
}

export interface CompiledVocalEnvelope {
  initialW1: number;
  initialOv: number;
  ramps: GainRamp[];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothStep(x: number, edge0: number, edge1: number): number {
  if (edge0 === edge1) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = clamp(Math.floor((sorted.length - 1) * p), 0, sorted.length - 1);
  return sorted[idx];
}

export function isNearIntegerMultiple(fA: number, fB: number, tol = 0.11): boolean {
  if (fA <= 0 || fB <= 0) return false;
  const ratio = fA > fB ? fA / fB : fB / fA;
  const nearest = Math.round(ratio);
  return nearest >= 2 && nearest <= 4 && Math.abs(ratio - nearest) < tol;
}

/**
 * Zero-phase symmetric triangular smoothing kernel (no causal lag or drift).
 */
function smoothZeroPhase(src: Float32Array, radius: number): Float32Array {
  const n = src.length;
  const out = new Float32Array(n);
  if (n === 0 || radius <= 0) {
    out.set(src);
    return out;
  }
  const r = Math.min(radius, n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let wSum = 0;
    const lo = Math.max(0, i - r);
    const hi = Math.min(n - 1, i + r);
    for (let k = lo; k <= hi; k++) {
      const w = r + 1 - Math.abs(k - i);
      sum += src[k] * w;
      wSum += w;
    }
    out[i] = wSum > 0 ? sum / wSum : src[i];
  }
  return out;
}

/**
 * Bidirectional 9-frame median F0 stabilization + isolated octave-flip suppression.
 */
function stabilizeF0Track(
  f0Raw: Float32Array,
  salience: Float32Array,
  hopSec: number
): Float32Array {
  const n = f0Raw.length;
  const med = new Float32Array(n);
  const win: number[] = [];

  for (let f = 0; f < n; f++) {
    win.length = 0;
    const lo = Math.max(0, f - 4);
    const hi = Math.min(n - 1, f + 4);
    for (let k = lo; k <= hi; k++) {
      if (f0Raw[k] > 0 && salience[k] >= 0.7) {
        win.push(f0Raw[k]);
      }
    }
    if (win.length >= 2) {
      win.sort((a, b) => a - b);
      med[f] = win[win.length >> 1];
    } else {
      med[f] = f0Raw[f];
    }
  }

  // Suppress brief octave jumps (~2x or ~0.5x) flanked by matching neighbors on both sides
  const maxFlipFrames = Math.max(2, Math.round(0.55 / Math.max(0.01, hopSec)));
  const out = new Float32Array(med);
  let i = 0;
  while (i < n) {
    if (med[i] <= 0) {
      i++;
      continue;
    }
    // Look ahead for a sudden ~octave jump (~10..14 semitones) that returns within maxFlipFrames
    let anchorL = 0;
    for (let k = i - 1; k >= Math.max(0, i - 6); k--) {
      if (out[k] > 0) {
        anchorL = out[k];
        break;
      }
    }
    if (anchorL > 0) {
      const semi = 12 * Math.log2(med[i] / anchorL);
      const isOctUp = semi >= 9.5 && semi <= 14.5;
      const isOctDn = semi <= -9.5 && semi >= -14.5;
      if (isOctUp || isOctDn) {
        let j = i + 1;
        while (j < n && j - i <= maxFlipFrames) {
          if (med[j] > 0) {
            const sj = 12 * Math.log2(med[j] / anchorL);
            if (Math.abs(sj) <= 4.2) break;
          }
          j++;
        }
        if (j < n && j - i <= maxFlipFrames && med[j] > 0) {
          const factor = isOctUp ? 0.5 : 2.0;
          for (let k = i; k < j; k++) {
            if (med[k] > 0) out[k] = med[k] * factor;
          }
          i = j;
          continue;
        }
      }
    }
    i++;
  }
  return out;
}

/**
 * 3-state Viterbi decoder across the entire song:
 *   0 = instrumental / pause, 1 = vocal 1 (lower), 2 = vocal 2 (higher)
 * Uses heavy phrase-level switch penalties that stay intact over brief breaths (<0.5s)
 * so voices never ping-pong randomly between channels mid-line.
 */
function viterbiSegment3State(
  costInst: Float32Array,
  costV1: Float32Array,
  costV2: Float32Array,
  gapDurationSec: Float32Array,
  speakerSwitchPen: number,
  toInstPen: number,
  fromInstPen: number
): Int8Array {
  const n = costInst.length;
  const back = new Uint8Array(n * 3);
  const dp = new Float64Array(3);
  const next = new Float64Array(3);

  dp[0] = costInst[0] * 0.5;
  dp[1] = costV1[0] * 0.5;
  dp[2] = costV2[0] * 0.5;

  for (let f = 0; f < n; f++) {
    const gap = gapDurationSec[f];
    // Brief breaths (<0.5s) keep full switch penalty; real inter-phrase pauses relax it gracefully
    const gapScale = gap >= 1.5 ? 0.35 : gap >= 0.5 ? 0.55 : 1.0;
    const sw = speakerSwitchPen * gapScale;
    const toI = toInstPen * (gap >= 1.0 ? 0.45 : gap >= 0.5 ? 0.72 : 1.0);
    const frI = fromInstPen * (gap >= 0.5 ? 0.75 : 1.0);

    const emis0 = costInst[f];
    const emis1 = costV1[f];
    const emis2 = costV2[f];

    // Target 0 (instrumental)
    let best0 = dp[0];
    let bIdx0 = 0;
    if (dp[1] + toI < best0) {
      best0 = dp[1] + toI;
      bIdx0 = 1;
    }
    if (dp[2] + toI < best0) {
      best0 = dp[2] + toI;
      bIdx0 = 2;
    }
    next[0] = best0 + emis0;
    back[f * 3] = bIdx0;

    // Target 1 (V1)
    let best1 = dp[1];
    let bIdx1 = 1;
    if (dp[0] + frI < best1) {
      best1 = dp[0] + frI;
      bIdx1 = 0;
    }
    if (dp[2] + sw < best1) {
      best1 = dp[2] + sw;
      bIdx1 = 2;
    }
    next[1] = best1 + emis1;
    back[f * 3 + 1] = bIdx1;

    // Target 2 (V2)
    let best2 = dp[2];
    let bIdx2 = 2;
    if (dp[0] + frI < best2) {
      best2 = dp[0] + frI;
      bIdx2 = 0;
    }
    if (dp[1] + sw < best2) {
      best2 = dp[1] + sw;
      bIdx2 = 1;
    }
    next[2] = best2 + emis2;
    back[f * 3 + 2] = bIdx2;

    const minVal = Math.min(next[0], next[1], next[2]);
    dp[0] = next[0] - minVal;
    dp[1] = next[1] - minVal;
    dp[2] = next[2] - minVal;
  }

  const out = new Int8Array(n);
  let state = 0;
  if (dp[1] < dp[state]) state = 1;
  if (dp[2] < dp[state]) state = 2;
  for (let f = n - 1; f >= 0; f--) {
    out[f] = state;
    state = back[f * 3 + state];
  }
  return out;
}

interface RawRun {
  startF: number;
  endF: number; // exclusive
  role: VocalSegmentRole;
}

function mergeAdjacentRuns(runs: RawRun[]): RawRun[] {
  const out: RawRun[] = [];
  for (const r of runs) {
    if (r.endF <= r.startF) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === r.role) {
      prev.endF = r.endF;
    } else {
      out.push({ startF: r.startF, endF: r.endF, role: r.role });
    }
  }
  return out;
}

function findValleyFrame(rmsSmooth: Float32Array, startF: number, endF: number): number {
  const lo = clamp(startF, 0, Math.max(0, rmsSmooth.length - 1));
  const hi = clamp(endF, lo, rmsSmooth.length);
  let bestF = lo;
  let bestVal = Infinity;
  for (let f = lo; f < hi; f++) {
    if (rmsSmooth[f] < bestVal) {
      bestVal = rmsSmooth[f];
      bestF = f;
    }
  }
  return bestF;
}

function roleToChannel(role: VocalSegmentRole, detectedType: 'solo' | 'duet'): PlannedChannelZone {
  if (role === 'instrumental') return 'wide';
  if (detectedType === 'solo') return 'center';
  if (role === 'v1') return 'left';
  if (role === 'v2') return 'right';
  return 'center';
}

function roundSec(sec: number, maxSec: number): number {
  return Number(clamp(sec, 0, maxSec).toFixed(2));
}

/**
 * Full-song global pre-scan & routing planner.
 * Reads the entire track's feature trajectory before a single output stem sample is generated,
 * computes exact vocalist start/stop timestamps snapped to natural energy valleys, eliminates
 * short mid-phrase flickers and breath wobbles, and outputs guided separation curves.
 */
export function buildSongRoutingPlan(feat: SongScanFeatures): SongPlanBuildResult {
  const {
    totalFrames: n,
    hopSec,
    durationSec,
    rmsBand,
    flatness,
    f0Raw,
    salience,
    secondF0,
    secondSalience,
    harmRatio,
    centroidHz,
    brightRatio,
    vocalCoreRatio,
    mode,
  } = feat;

  const isShortClip = durationSec < 12;
  const crossfadeMs = isShortClip ? 200 : 340;

  // Guard for very short / silent audio
  if (n < 6 || durationSec <= 0.25) {
    const emptyPlan: SongRoutingPlan = {
      version: SONG_PLAN_VERSION,
      durationSec: Number(Math.max(0, durationSec).toFixed(2)),
      detectedType: 'solo',
      confidence: 35,
      vocalist1Hz: 180,
      vocalist2Hz: 340,
      pitchGapSemitones: 0,
      crossfadeMs,
      plannedTransitions: 0,
      suppressedFlickers: 0,
      vocalSegments: [
        {
          id: 'cue_1',
          startSec: 0,
          endSec: Number(Math.max(0, durationSec).toFixed(2)),
          durationSec: Number(Math.max(0, durationSec).toFixed(2)),
          role: 'instrumental',
          targetChannel: 'wide',
          avgPitchHz: 0,
          confidence: 35,
        },
      ],
      instrumentSpans: [],
      scannedAt: new Date().toISOString(),
    };
    return {
      plan: emptyPlan,
      vadPlan: new Float32Array(n).fill(0.5),
      f0Guided: new Float32Array(f0Raw),
      vocalProb: new Float32Array(n).fill(0.5),
      vocalist1SharePct: 0,
      vocalist2SharePct: 0,
      overlapPct: 0,
      detectionNote: 'Track is too short for full-song segmentation — keeping vocals centered.',
    };
  }

  // 1. Bidirectional pitch stabilization & zero-phase RMS smoothing
  const f0Stable = stabilizeF0Track(f0Raw, salience, hopSec);
  const rmsSmooth = smoothZeroPhase(rmsBand, 2);

  let peakRms = 0;
  const nonZeroRms: number[] = [];
  for (let f = 0; f < n; f++) {
    const r = rmsBand[f];
    if (r > peakRms) peakRms = r;
    if (r > 1e-4) nonZeroRms.push(r);
  }
  nonZeroRms.sort((a, b) => a - b);
  const rmsP85 = percentile(nonZeroRms, 0.85) || peakRms;
  const activeThresh =
    mode === 'isolated_vocal'
      ? Math.max(0.005, peakRms * 0.12)
      : Math.max(0.012, rmsP85 * 0.16);
  const silenceGate = activeThresh * 0.55;

  // 2. Non-causal gap duration (total seconds of contiguous low-energy pause containing frame f)
  const gapDurationSec = new Float32Array(n);
  {
    let f = 0;
    while (f < n) {
      if (rmsSmooth[f] < activeThresh) {
        let j = f + 1;
        while (j < n && rmsSmooth[j] < activeThresh) j++;
        const dur = (j - f) * hopSec;
        for (let k = f; k < j; k++) gapDurationSec[k] = dur;
        f = j;
      } else {
        f++;
      }
    }
  }

  // 3. Smoothed polyphony indicator (orchestral chords/interludes have strong second non-harmonic pitches)
  const rawPoly = new Float32Array(n);
  if (mode === 'full_mix') {
    for (let f = 0; f < n; f++) {
      if (
        rmsBand[f] >= activeThresh &&
        f0Raw[f] > 0 &&
        secondF0[f] > 0 &&
        salience[f] >= 1.1 &&
        secondSalience[f] >= salience[f] * 0.42 &&
        secondSalience[f] >= 0.9
      ) {
        rawPoly[f] = 1.0;
      }
    }
  }
  const polyRate = smoothZeroPhase(rawPoly, isShortClip ? 4 : 10);

  // Anchor only the upper ceiling to song P85 (keeping fixed low acoustic floors so vocal-heavy songs never self-censor)
  const activeHr: number[] = [];
  const activeSal: number[] = [];
  if (mode === 'full_mix') {
    for (let f = 0; f < n; f++) {
      if (rmsBand[f] >= activeThresh && f0Stable[f] > 0) {
        activeHr.push(harmRatio[f]);
        activeSal.push(salience[f]);
      }
    }
    activeHr.sort((a, b) => a - b);
    activeSal.sort((a, b) => a - b);
  }
  const salHi = activeSal.length >= 20 ? clamp(percentile(activeSal, 0.85), 3.3, 5.8) : 3.6;
  const salLo = Math.max(1.6, salHi - 2.0);
  const hrHi = activeHr.length >= 20 ? clamp(percentile(activeHr, 0.85), 0.76, 0.95) : 0.78;
  const hrLo = Math.max(0.44, hrHi - 0.34);

  // Additive acoustic vocal presence probability (avoids multiplicative collapse on real orchestral mixes)
  const rawVocalProb = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    const r = rmsBand[f];
    const f0 = f0Stable[f];
    if (r < silenceGate) {
      rawVocalProb[f] = 0;
      continue;
    }
    const levelScore = smoothStep(r, silenceGate, activeThresh * 2.1);
    if (mode === 'isolated_vocal') {
      const salS = smoothStep(salience[f], 0.55, 1.8);
      rawVocalProb[f] = clamp(levelScore * (0.45 + 0.55 * salS), 0, 1);
      continue;
    }
    if (f0 <= 0) {
      rawVocalProb[f] = 0.08 * levelScore;
      continue;
    }
    const salScore = smoothStep(salience[f], salLo, salHi);
    const hrScore = smoothStep(harmRatio[f], hrLo, hrHi);
    const tonalScore = 1 - smoothStep(flatness[f], 0.24, 0.48);
    const coreScore = vocalCoreRatio ? smoothStep(vocalCoreRatio[f], 0.2, 0.66) : 0.75;
    const monoScore = 1 - smoothStep(polyRate[f], 0.34, 0.62);

    // Centered pitch stability on stabilized F0 (~420 ms window) — erratic arpeggios/flute runs score lower
    let devSum = 0;
    let devCnt = 0;
    const logF0 = Math.log2(f0);
    const lo = Math.max(0, f - 4);
    const hi = Math.min(n - 1, f + 4);
    for (let k = lo; k <= hi; k++) {
      if (f0Stable[k] > 0 && salience[k] >= 0.85) {
        devSum += Math.abs(12 * (Math.log2(f0Stable[k]) - logF0));
        devCnt++;
      }
    }
    const meanDev = devCnt > 0 ? devSum / devCnt : 0;
    const stabScore = 1 - 0.55 * smoothStep(meanDev, 1.8, 5.5);

    const baseVocal =
      0.1 * salScore +
      0.3 * hrScore +
      0.06 * tonalScore +
      0.1 * stabScore +
      0.22 * coreScore +
      0.22 * monoScore;
    rawVocalProb[f] = clamp(levelScore * baseVocal, 0, 1);
  }

  // Zero-phase centered smoothing (~370 ms radius) eliminates per-syllable dips
  const vocalProb = smoothZeroPhase(rawVocalProb, isShortClip ? 4 : 8);

  // 4. Global 2-singer clustering in (log2(f0), brightness, log2(centroid))
  const voicedIndices: number[] = [];
  for (let f = 0; f < n; f++) {
    const f0 = f0Stable[f];
    if (
      rmsBand[f] >= activeThresh &&
      f0 >= 95 &&
      f0 <= 860 &&
      salience[f] >= 1.15 &&
      (mode === 'isolated_vocal' || vocalProb[f] >= 0.5 || rawVocalProb[f] >= 0.58)
    ) {
      voicedIndices.push(f);
    }
  }
  // Fallback if an extremely noisy/dense song had few frames passing vocalProb >= 0.50
  if (voicedIndices.length < 12) {
    voicedIndices.length = 0;
    for (let f = 0; f < n; f++) {
      if (rmsBand[f] >= activeThresh && f0Stable[f] >= 95 && f0Stable[f] <= 860 && salience[f] >= 1.0) {
        voicedIndices.push(f);
      }
    }
  }

  let c1Log = Math.log2(165);
  let c2Log = Math.log2(360);
  let c1Bright = -0.5;
  let c2Bright = 0.5;
  let c1Cent = -0.5;
  let c2Cent = 0.5;
  let sepSemitones = 0;
  let detectedType: 'solo' | 'duet' = 'solo';
  let confidence = 38;
  let detectionNote =
    'Limited clear pitched vocal segments detected — keeping vocals safely centered in both channels.';
  let suppressedFlickers = 0;

  let runs: RawRun[] = [{ startF: 0, endF: n, role: 'instrumental' }];

  if (voicedIndices.length >= 10) {
    const logPitches = voicedIndices.map((idx) => Math.log2(f0Stable[idx]));
    const sortedPitches = [...logPitches].sort((a, b) => a - b);
    const brights = voicedIndices.map((idx) => brightRatio[idx]);
    const cents = voicedIndices.map((idx) => Math.log2(Math.max(120, centroidHz[idx] || 600)));

    const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
    const std = (arr: number[], m: number, floor: number) =>
      Math.max(floor, Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, arr.length)));

    const bMean = mean(brights);
    const bStd = std(brights, bMean, 0.06);
    const cMean = mean(cents);
    const cStd = std(cents, cMean, 0.12);

    const p18 = percentile(sortedPitches, 0.18);
    const p82 = percentile(sortedPitches, 0.82);

    c1Log = p18;
    c2Log = Math.max(p18 + 0.16, p82);
    c1Bright = -0.55;
    c2Bright = 0.55;
    c1Cent = -0.5;
    c2Cent = 0.5;

    const assign = new Int8Array(voicedIndices.length);
    for (let iter = 0; iter < 20; iter++) {
      let s1L = 0, s2L = 0, s1B = 0, s2B = 0, s1C = 0, s2C = 0;
      let n1 = 0, n2 = 0;
      for (let i = 0; i < voicedIndices.length; i++) {
        const lp = logPitches[i];
        const bn = (brights[i] - bMean) / bStd;
        const cn = (cents[i] - cMean) / cStd;
        const d1 = (lp - c1Log) ** 2 + 0.06 * (bn - c1Bright) ** 2 + 0.04 * (cn - c1Cent) ** 2;
        const d2 = (lp - c2Log) ** 2 + 0.06 * (bn - c2Bright) ** 2 + 0.04 * (cn - c2Cent) ** 2;
        if (d1 <= d2) {
          assign[i] = 1;
          s1L += lp; s1B += bn; s1C += cn; n1++;
        } else {
          assign[i] = 2;
          s2L += lp; s2B += bn; s2C += cn; n2++;
        }
      }
      if (n1 === 0 || n2 === 0) break;
      c1Log = s1L / n1;
      c2Log = s2L / n2;
      c1Bright = s1B / n1;
      c2Bright = s2B / n2;
      c1Cent = s1C / n1;
      c2Cent = s2C / n2;
    }

    if (c1Log > c2Log) {
      [c1Log, c2Log] = [c2Log, c1Log];
      [c1Bright, c2Bright] = [c2Bright, c1Bright];
      [c1Cent, c2Cent] = [c2Cent, c1Cent];
      for (let i = 0; i < assign.length; i++) assign[i] = assign[i] === 1 ? 2 : 1;
    }

    sepSemitones = 12 * (c2Log - c1Log);
    let n1 = 0, n2 = 0, var1 = 0, var2 = 0;
    for (let i = 0; i < voicedIndices.length; i++) {
      const semi = logPitches[i] * 12;
      if (assign[i] === 1) {
        n1++;
        var1 += (semi - c1Log * 12) ** 2;
      } else {
        n2++;
        var2 += (semi - c2Log * 12) ** 2;
      }
    }

    const stdSemi1 = clamp(Math.sqrt(n1 > 1 ? var1 / (n1 - 1) : 2.6), 1.9, 5.2);
    const stdSemi2 = clamp(Math.sqrt(n2 > 1 ? var2 / (n2 - 1) : 2.6), 1.9, 5.2);
    const midLog = 0.5 * (c1Log + c2Log);

    // 5. Build normalized, capped emission costs for global 3-state Viterbi (inst / v1 / v2)
    const costInst = new Float32Array(n);
    const costV1 = new Float32Array(n);
    const costV2 = new Float32Array(n);
    const rawOv = new Float32Array(n);

    // Instrumental threshold tuned to additive vocalProb so expressive singing stays locked in vocal cues
    // while polyphonic orchestral breaks route cleanly to the balanced wide instrument stage
    const instThresh = mode === 'isolated_vocal' ? 0.2 : isShortClip ? 0.34 : 0.57;
    const c1Semi = c1Log * 12;
    const c2Semi = c2Log * 12;

    for (let f = 0; f < n; f++) {
      const r = rmsSmooth[f];
      const vp = vocalProb[f];
      const f0 = f0Stable[f];
      const sal = salience[f];

      if (r < silenceGate) {
        // Silence: slight preference for instrumental/pause, tiny enough that brief breaths stay locked
        costInst[f] = 0;
        costV1[f] = 0.28;
        costV2[f] = 0.28;
        continue;
      }

      if (vp < instThresh) {
        const deficit = (instThresh - vp) / Math.max(0.08, instThresh);
        costInst[f] = 0;
        const vPen = 0.35 + 1.85 * deficit;
        costV1[f] = vPen;
        costV2[f] = vPen;
      } else {
        const excess = clamp((vp - instThresh) / Math.max(0.15, 1 - instThresh), 0, 1);
        costInst[f] = 0.28 + 1.85 * excess;
        costV1[f] = 0;
        costV2[f] = 0;
      }

      if (r >= activeThresh && f0 >= 95 && f0 <= 860 && sal >= 0.85) {
        const semi = Math.log2(f0) * 12;
        // One-sided outer clamping: singing below c1 maximally favors V1 and above c2 maximally favors V2
        const z1 = semi <= c1Semi ? 0 : clamp((semi - c1Semi) / stdSemi1, 0, 2.2);
        const z2 = semi >= c2Semi ? 0 : clamp((c2Semi - semi) / stdSemi2, 0, 2.2);
        // Capped confidence weight so a single noisy frame can never overpower switch penalty
        const confW = clamp((sal - 0.55) * 0.38, 0.25, 0.95);
        const bn = clamp((brightRatio[f] - bMean) / bStd, -2.5, 2.5);
        const cn = clamp((Math.log2(Math.max(120, centroidHz[f] || 600)) - cMean) / cStd, -2.5, 2.5);
        const timbre1 = Math.min(1.0, 0.14 * (bn - c1Bright) ** 2 + 0.1 * (cn - c1Cent) ** 2);
        const timbre2 = Math.min(1.0, 0.14 * (bn - c2Bright) ** 2 + 0.1 * (cn - c2Cent) ** 2);
        const id1 = confW * (z1 * z1) + timbre1;
        const id2 = confW * (z2 * z2) + timbre2;
        // Subtract min so the winning singer is never penalized against 'instrumental' for expressive high/low notes
        const idDiff = Math.min(2.4, Math.abs(id1 - id2));
        if (id1 <= id2) costV2[f] += idDiff;
        else costV1[f] += idDiff;
      } else {
        // Consonant / unvoiced frame: tiny neutral timbre nudge so Viterbi stays firmly on current singer
        const bn = clamp((brightRatio[f] - bMean) / bStd, -2.0, 2.0);
        const t1 = 0.08 * (bn - c1Bright) ** 2;
        const t2 = 0.08 * (bn - c2Bright) ** 2;
        const tMin = Math.min(t1, t2);
        costV1[f] += t1 - tMin;
        costV2[f] += t2 - tMin;
      }

      // Residual-guarded dual-pitch simultaneous overlap check
      if (
        sepSemitones >= 4.5 &&
        r >= activeThresh &&
        f0Raw[f] > 0 &&
        secondF0[f] > 0 &&
        sal >= 1.3 &&
        secondSalience[f] >= sal * 0.42 &&
        secondSalience[f] >= 0.95
      ) {
        const loHz = Math.min(f0Raw[f], secondF0[f]);
        const hiHz = Math.max(f0Raw[f], secondF0[f]);
        const loLog = Math.log2(loHz);
        const hiLog = Math.max(loLog, Math.log2(hiHz));
        const spansSplit =
          loLog < midLog &&
          hiLog > midLog &&
          Math.abs(12 * (loLog - c1Log)) <= 5.5 &&
          Math.abs(12 * (hiLog - c2Log)) <= 6.0;
        if (spansSplit && !isNearIntegerMultiple(loHz, hiHz, 0.12)) {
          rawOv[f] = 1.0;
        }
      }
    }

    // Heavy phrase-scale switch penalties prevent random mid-line channel jumping
    const speakerSwitchPen = isShortClip ? 11.5 : 30.0;
    const toInstPen = isShortClip ? 14.0 : 24.0;
    const fromInstPen = isShortClip ? 6.0 : 10.0;

    const states = viterbiSegment3State(
      costInst,
      costV1,
      costV2,
      gapDurationSec,
      speakerSwitchPen,
      toInstPen,
      fromInstPen
    );

    // 6. Convert frame states into contiguous runs & prune short flickers / bridge breath pauses
    runs = [];
    for (let f = 0; f < n; f++) {
      const role: VocalSegmentRole = states[f] === 1 ? 'v1' : states[f] === 2 ? 'v2' : 'instrumental';
      const prev = runs[runs.length - 1];
      if (prev && prev.role === role) prev.endF = f + 1;
      else runs.push({ startF: f, endF: f + 1, role });
    }

    // Also count how many raw frame-level pitch flips existed vs final runs
    let rawFlips = 0;
    let lastRawSpeaker = 0;
    for (let f = 0; f < n; f++) {
      if (rmsBand[f] >= activeThresh && f0Raw[f] > 0 && salience[f] >= 1.15) {
        const lp = Math.log2(f0Raw[f]);
        const sp = lp <= midLog ? 1 : 2;
        if (lastRawSpeaker !== 0 && sp !== lastRawSpeaker) rawFlips++;
        lastRawSpeaker = sp;
      }
    }

    const minSpeakerFrames = Math.max(4, Math.round((isShortClip ? 0.72 : 1.75) / hopSec));
    const maxSameBreathFrames = Math.max(3, Math.round((isShortClip ? 0.65 : 2.8) / hopSec));
    const minInstFrames = Math.max(4, Math.round((isShortClip ? 0.9 : 2.1) / hopSec));

    for (let pass = 0; pass < 10; pass++) {
      let changed = false;
      runs = mergeAdjacentRuns(runs);

      // (a) Bridge short instrumental/breath gaps between the SAME singer (zero breath wobble!)
      for (let i = 1; i < runs.length - 1; i++) {
        const cur = runs[i];
        const prev = runs[i - 1];
        const next = runs[i + 1];
        if (
          cur.role === 'instrumental' &&
          prev.role === next.role &&
          (prev.role === 'v1' || prev.role === 'v2') &&
          cur.endF - cur.startF < maxSameBreathFrames
        ) {
          cur.role = prev.role;
          suppressedFlickers++;
          changed = true;
        }
      }
      if (changed) {
        runs = mergeAdjacentRuns(runs);
        continue;
      }

      // (b) Absorb brief instrumental runs between two different singers (split cleanly at RMS valley)
      for (let i = 1; i < runs.length - 1; i++) {
        const cur = runs[i];
        const prev = runs[i - 1];
        const next = runs[i + 1];
        if (
          cur.role === 'instrumental' &&
          (prev.role === 'v1' || prev.role === 'v2') &&
          (next.role === 'v1' || next.role === 'v2') &&
          prev.role !== next.role &&
          cur.endF - cur.startF < minInstFrames
        ) {
          const splitF = findValleyFrame(rmsSmooth, cur.startF, cur.endF);
          prev.endF = splitF;
          next.startF = splitF;
          cur.endF = cur.startF;
          changed = true;
          break;
        }
      }
      if (changed) {
        runs = mergeAdjacentRuns(runs);
        continue;
      }

      // (c) Absorb brief unstable speaker islands (< minSpeakerFrames)
      for (let i = 0; i < runs.length; i++) {
        const cur = runs[i];
        const len = cur.endF - cur.startF;
        if ((cur.role === 'v1' || cur.role === 'v2') && len < minSpeakerFrames) {
          const prev = i > 0 ? runs[i - 1] : null;
          const next = i + 1 < runs.length ? runs[i + 1] : null;
          if (prev && next && prev.role === next.role) {
            // V1 -> brief V2 -> V1  OR  inst -> brief V1 -> inst
            cur.role = prev.role;
            suppressedFlickers++;
            changed = true;
            break;
          }
          if (!prev && next && len < Math.round(minSpeakerFrames * 0.85)) {
            cur.role = next.role;
            suppressedFlickers++;
            changed = true;
            break;
          }
          if (prev && !next && len < Math.round(minSpeakerFrames * 0.85)) {
            cur.role = prev.role;
            suppressedFlickers++;
            changed = true;
            break;
          }
          if (prev && next) {
            // Pick whichever neighbor has lower average cost over this island
            let cPrev = 0;
            let cNext = 0;
            for (let f = cur.startF; f < cur.endF; f++) {
              cPrev += prev.role === 'v1' ? costV1[f] : prev.role === 'v2' ? costV2[f] : costInst[f];
              cNext += next.role === 'v1' ? costV1[f] : next.role === 'v2' ? costV2[f] : costInst[f];
            }
            cur.role = cPrev <= cNext ? prev.role : next.role;
            suppressedFlickers++;
            changed = true;
            break;
          }
        }
      }
      if (changed) {
        runs = mergeAdjacentRuns(runs);
        continue;
      }

      // (d) Absorb tiny leading/trailing instrumental sliver (< 0.45s) unless whole song is instrumental
      if (runs.length > 1) {
        const tinyEdge = Math.max(2, Math.round(0.45 / hopSec));
        if (runs[0].role === 'instrumental' && runs[0].endF - runs[0].startF < tinyEdge) {
          runs[0].role = runs[1].role;
          changed = true;
        } else if (
          runs[runs.length - 1].role === 'instrumental' &&
          runs[runs.length - 1].endF - runs[runs.length - 1].startF < tinyEdge
        ) {
          runs[runs.length - 1].role = runs[runs.length - 2].role;
          changed = true;
        }
      }
      if (!changed) break;
    }
    runs = mergeAdjacentRuns(runs);

    // Count also how many unstable Viterbi-filtered raw flips were prevented (honest lower bound)
    const finalSpeakerRuns = runs.filter((r) => r.role === 'v1' || r.role === 'v2').length;
    const rawTransitions = Math.max(0, rawFlips - Math.max(0, finalSpeakerRuns - 1));
    suppressedFlickers = Math.max(suppressedFlickers, Math.min(rawTransitions, Math.round(rawTransitions * 0.5)));

    // 7. Overlay sustained residual-guarded simultaneous overlap ('both') segments
    const ovWinRadius = isShortClip ? 3 : 4;
    const ovMinHits = isShortClip ? 4 : 5;
    const ovMask = new Uint8Array(n);
    for (let f = 0; f < n; f++) {
      let hits = 0;
      for (let k = Math.max(0, f - ovWinRadius); k <= Math.min(n - 1, f + ovWinRadius); k++) {
        if (rawOv[k] >= 0.5) hits++;
      }
      if (hits >= ovMinHits) ovMask[f] = 1;
    }
    // Extract & prune overlap runs
    let ovRuns: Array<{ startF: number; endF: number }> = [];
    for (let f = 0; f < n; f++) {
      if (ovMask[f]) {
        const prev = ovRuns[ovRuns.length - 1];
        if (prev && f - prev.endF <= Math.round(0.6 / hopSec)) prev.endF = f + 1;
        else ovRuns.push({ startF: f, endF: f + 1 });
      }
    }
    const minOvFrames = Math.max(4, Math.round((isShortClip ? 0.42 : 0.85) / hopSec));
    ovRuns = ovRuns.filter((r) => r.endF - r.startF >= minOvFrames);

    if (ovRuns.length > 0) {
      const frameRoles: VocalSegmentRole[] = new Array(n).fill('instrumental');
      for (const r of runs) {
        for (let f = r.startF; f < r.endF; f++) frameRoles[f] = r.role;
      }
      for (const ov of ovRuns) {
        for (let f = ov.startF; f < ov.endF; f++) {
          if (
            frameRoles[f] !== 'instrumental' ||
            (vocalProb[f] >= instThresh * 0.45 && rmsSmooth[f] >= rmsP85 * 0.62)
          ) {
            frameRoles[f] = 'both';
          }
        }
      }
      runs = [];
      for (let f = 0; f < n; f++) {
        const prev = runs[runs.length - 1];
        if (prev && prev.role === frameRoles[f]) prev.endF = f + 1;
        else runs.push({ startF: f, endF: f + 1, role: frameRoles[f] });
      }
      // Collapse any tiny residual sliver (<0.35s) created by splitting around an overlap
      const minSliver = Math.max(2, Math.round(0.35 / hopSec));
      for (let i = 0; i < runs.length; i++) {
        if (runs[i].role !== 'both' && runs[i].endF - runs[i].startF < minSliver) {
          runs[i].role = 'both';
        }
      }
      runs = mergeAdjacentRuns(runs);
    }

    // 8. Snap every segment boundary to the lowest-RMS quiet valley (never mid-syllable!)
    const snapRadius = Math.max(2, Math.round((isShortClip ? 0.16 : 0.38) / hopSec));
    for (let i = 0; i < runs.length - 1; i++) {
      const left = runs[i];
      const right = runs[i + 1];
      const bnd = left.endF;
      const maxShiftL = Math.floor((left.endF - left.startF) * 0.25);
      const maxShiftR = Math.floor((right.endF - right.startF) * 0.25);
      const searchLo = bnd - Math.min(snapRadius, maxShiftL);
      const searchHi = bnd + Math.min(snapRadius, maxShiftR) + 1;
      // Gently prefer boundaries close to the original semantic edge if RMS is flat
      let bestF = bnd;
      let bestScore = Infinity;
      let maxLocalRms = 1e-6;
      for (let f = searchLo; f < searchHi; f++) {
        if (rmsSmooth[f] > maxLocalRms) maxLocalRms = rmsSmooth[f];
      }
      for (let f = searchLo; f < searchHi; f++) {
        const distPen = 0.08 * (Math.abs(f - bnd) / Math.max(1, snapRadius));
        const sc = rmsSmooth[f] / maxLocalRms + distPen;
        if (sc < bestScore) {
          bestScore = sc;
          bestF = f;
        }
      }
      left.endF = bestF;
      right.startF = bestF;
    }
    runs = mergeAdjacentRuns(runs);

    // 9. Classify solo vs duet honestly from global cluster separation + planned phrase continuity
    const v1Var = n1 > 1 ? var1 / (n1 - 1) : 0.25;
    const v2Var = n2 > 1 ? var2 / (n2 - 1) : 0.25;
    const ashmanD = (Math.SQRT2 * sepSemitones) / Math.sqrt(v1Var + v2Var + 2.0);
    const brightGap = Math.abs(c2Bright - c1Bright);

    let plannedV1F = 0;
    let plannedV2F = 0;
    let speakerRunCnt = 0;
    let speakerRunFrames = 0;
    for (const r of runs) {
      const len = r.endF - r.startF;
      if (r.role === 'v1') {
        plannedV1F += len;
        speakerRunCnt++;
        speakerRunFrames += len;
      } else if (r.role === 'v2') {
        plannedV2F += len;
        speakerRunCnt++;
        speakerRunFrames += len;
      }
    }
    const rawMinShare = Math.min(n1, n2) / Math.max(1, n1 + n2);
    const plannedMinShare =
      plannedV1F + plannedV2F > 0
        ? Math.min(plannedV1F, plannedV2F) / (plannedV1F + plannedV2F)
        : 0;
    const minShare = Math.max(rawMinShare * 0.75, plannedMinShare);
    const avgRunSec = speakerRunCnt > 0 ? (speakerRunFrames / speakerRunCnt) * hopSec : 0;

    const pitchScore = clamp((sepSemitones - 4.2) / 7.5, 0, 1);
    const bimodalityScore = clamp((ashmanD - 1.5) / 2.1, 0, 1);
    const balanceScore = clamp((minShare - 0.12) / 0.26, 0, 1);
    const continuityScore = clamp((avgRunSec - 0.5) / 1.4, 0, 1);
    const timbreBonus = clamp((brightGap - 0.2) * 0.1, 0, 0.14);
    const octavePenalty =
      Math.abs(sepSemitones - 12) < 0.9 && brightGap < 0.22 && avgRunSec < 0.9 ? 0.28 : 0;

    const duetScore = clamp(
      pitchScore * 0.32 +
        bimodalityScore * 0.28 +
        balanceScore * 0.22 +
        continuityScore * 0.18 +
        timbreBonus -
        octavePenalty,
      0,
      1
    );

    const hasBothPlanned = plannedV1F > 0 && plannedV2F > 0;
    const isDuet =
      hasBothPlanned &&
      sepSemitones >= 5.0 &&
      minShare >= 0.14 &&
      ashmanD >= 1.7 &&
      avgRunSec >= 0.7 &&
      duetScore >= 0.5;

    detectedType = isDuet ? 'duet' : 'solo';
    const c1Freq = Math.pow(2, c1Log);
    const c2Freq = Math.pow(2, c2Log);

    if (isDuet) {
      confidence = Math.round(clamp(52 + (duetScore - 0.5) * 76, 52, 88));
    } else {
      const soloScore = 1 - duetScore;
      confidence = Math.round(clamp(52 + soloScore * 38, 50, 86));
      if (sepSemitones >= 5.0 && !hasBothPlanned) {
        detectionNote = `One sustained dominant vocalist detected (~${Math.round(
          n1 >= n2 ? c1Freq : c2Freq
        )} Hz). Keeping vocals locked smoothly to center across the full track; switch to Duet to force a split.`;
      } else {
        detectionNote = `Single continuous vocal register detected (${sepSemitones.toFixed(
          1
        )} semitone cluster span). Keeping vocals locked smoothly to center in both channels.`;
      }
    }
  }

  const c1Freq = Math.pow(2, c1Log);
  const c2Freq = Math.pow(2, c2Log);

  // 10. Convert raw runs into timestamped VocalCueSegment list
  const vocalSegments: VocalCueSegment[] = [];
  let v1FramesTotal = 0;
  let v2FramesTotal = 0;
  let bothFramesTotal = 0;
  let plannedTransitions = 0;

  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    const startSec = i === 0 ? 0 : roundSec(r.startF * hopSec, durationSec);
    const endSec = i === runs.length - 1 ? roundSec(durationSec, durationSec) : roundSec(r.endF * hopSec, durationSec);
    const durSec = Number(Math.max(0, endSec - startSec).toFixed(2));
    const len = r.endF - r.startF;

    if (r.role === 'v1') v1FramesTotal += len;
    else if (r.role === 'v2') v2FramesTotal += len;
    else if (r.role === 'both') bothFramesTotal += len;

    if (i > 0 && r.role !== runs[i - 1].role) {
      plannedTransitions++;
    }

    // Average pitched F0 inside this segment
    let pSum = 0;
    let pCnt = 0;
    let vpSum = 0;
    for (let f = r.startF; f < r.endF; f++) {
      vpSum += vocalProb[f];
      if (f0Stable[f] > 0 && salience[f] >= 1.0) {
        pSum += f0Stable[f];
        pCnt++;
      }
    }
    const avgPitchHz = pCnt > 0 ? Math.round(pSum / pCnt) : r.role === 'v1' ? Math.round(c1Freq) : r.role === 'v2' ? Math.round(c2Freq) : 0;
    const avgVp = len > 0 ? vpSum / len : 0;
    const segConf =
      r.role === 'instrumental'
        ? Math.round(clamp(48 + (1 - avgVp) * 40, 42, 86))
        : Math.round(clamp(Math.min(confidence, 48 + avgVp * 42), 42, 88));

    vocalSegments.push({
      id: `cue_${i + 1}`,
      startSec,
      endSec,
      durationSec: durSec,
      role: r.role,
      targetChannel: roleToChannel(r.role, detectedType),
      avgPitchHz,
      confidence: segConf,
    });
  }

  const totalVocalFrames = v1FramesTotal + v2FramesTotal + bothFramesTotal;
  const vocalist1SharePct =
    totalVocalFrames > 0 ? Math.round((v1FramesTotal / totalVocalFrames) * 100) : 0;
  const vocalist2SharePct =
    totalVocalFrames > 0 ? Math.round((v2FramesTotal / totalVocalFrames) * 100) : 0;
  const overlapPct =
    totalVocalFrames > 0 ? Math.max(0, 100 - vocalist1SharePct - vocalist2SharePct) : 0;

  if (detectedType === 'duet') {
    const vocalCueCount = vocalSegments.filter((s) => s.role !== 'instrumental').length;
    detectionNote = `Pre-scanned full track (${durationSec.toFixed(1)}s) into ${vocalCueCount} locked vocal cues (~${Math.round(
      c1Freq
    )} Hz & ~${Math.round(c2Freq)} Hz, ${sepSemitones.toFixed(
      1
    )} st apart, ~${overlapPct}% overlap) with ${plannedTransitions} valley-aligned transitions (${suppressedFlickers} brief flips smoothed).`;
  }

  // 11. Build plan-guided per-frame VAD and F0 arrays for Pass 2 separation
  const rawVadPlan = new Float32Array(n);
  const f0Guided = new Float32Array(f0Stable);
  const useDuetPitchBias = detectedType === 'duet' && sepSemitones >= 5.0;

  for (const r of runs) {
    for (let f = r.startF; f < r.endF; f++) {
      const rLevel = smoothStep(rmsBand[f], silenceGate * 0.6, activeThresh * 1.4);
      if (r.role === 'instrumental') {
        // Keep orchestral interludes cleanly in the wide instrument stems (not pulling into vocals)
        rawVadPlan[f] = (0.1 + 0.1 * rawVocalProb[f]) * rLevel;
      } else {
        // Steady elevated vocal floor prevents a singer from dropping into opposite-side instruments mid-word
        rawVadPlan[f] = (0.78 + 0.22 * rawVocalProb[f]) * Math.max(0.25, rLevel);
        if (useDuetPitchBias && f0Guided[f] > 0) {
          if (r.role === 'v1') {
            const semi = 12 * Math.log2(f0Guided[f] / c1Freq);
            if (semi > 6.5) {
              const half = f0Guided[f] * 0.5;
              f0Guided[f] = Math.abs(12 * Math.log2(half / c1Freq)) <= 5.5 ? half : c1Freq;
            }
          } else if (r.role === 'v2') {
            const semi = 12 * Math.log2(f0Guided[f] / c2Freq);
            if (semi < -6.5) {
              const dbl = f0Guided[f] * 2.0;
              f0Guided[f] = Math.abs(12 * Math.log2(dbl / c2Freq)) <= 5.5 ? dbl : c2Freq;
            }
          }
        }
      }
    }
  }
  // Zero-phase boundary ramp (~185 ms) between planned vocal and instrumental cues
  const vadPlan = smoothZeroPhase(rawVadPlan, Math.max(2, Math.round(0.18 / hopSec)));

  const plan: SongRoutingPlan = {
    version: SONG_PLAN_VERSION,
    durationSec: Number(durationSec.toFixed(2)),
    detectedType,
    confidence,
    vocalist1Hz: Math.round(c1Freq),
    vocalist2Hz: Math.round(c2Freq),
    pitchGapSemitones: Number(sepSemitones.toFixed(1)),
    crossfadeMs,
    plannedTransitions,
    suppressedFlickers,
    vocalSegments,
    instrumentSpans: [],
    scannedAt: new Date().toISOString(),
  };

  return {
    plan,
    vadPlan,
    f0Guided,
    vocalProb,
    vocalist1SharePct,
    vocalist2SharePct,
    overlapPct,
    detectionNote,
  };
}

/**
 * Compiles a timestamped VocalCueSegment list into non-overlapping, valley-aligned
 * raised-cosine transition ramps for sample-accurate O(1) rendering.
 * Front-loads transitions before an incoming singer starts so their first syllable
 * arrives already anchored cleanly in their assigned channel.
 */
export function compileVocalEnvelope(
  segments: VocalCueSegment[],
  centerBlendOverlaps: boolean,
  crossfadeMs: number,
  durationSec: number
): CompiledVocalEnvelope {
  if (segments.length === 0) {
    return { initialW1: 0.5, initialOv: 0, ramps: [] };
  }

  const targetW1For = (idx: number): number => {
    const role = segments[idx].role;
    if (role === 'v1') return 1.0;
    if (role === 'v2') return 0.0;
    if (role === 'both') return centerBlendOverlaps ? 0.5 : 0.5;
    // Instrumental: if short gap (<2.2s) between two singers, hold destination center only if long
    if (segments[idx].durationSec < 2.2) {
      const prev = idx > 0 ? segments[idx - 1].role : null;
      const next = idx + 1 < segments.length ? segments[idx + 1].role : null;
      if (prev === next && (prev === 'v1' || prev === 'v2')) return prev === 'v1' ? 1.0 : 0.0;
      if (!prev && (next === 'v1' || next === 'v2')) return next === 'v1' ? 1.0 : 0.0;
      if (!next && (prev === 'v1' || prev === 'v2')) return prev === 'v1' ? 1.0 : 0.0;
    }
    return 0.5;
  };

  const targetOvFor = (idx: number): number => (segments[idx].role === 'both' ? 1.0 : 0.0);

  const baseFadeSec = clamp(crossfadeMs / 1000, 0.14, 0.65);
  const initialW1 = targetW1For(0);
  const initialOv = targetOvFor(0);
  const ramps: GainRamp[] = [];

  for (let i = 0; i < segments.length - 1; i++) {
    const fromW1 = targetW1For(i);
    const toW1 = targetW1For(i + 1);
    const fromOv = targetOvFor(i);
    const toOv = targetOvFor(i + 1);
    if (Math.abs(toW1 - fromW1) < 1e-4 && Math.abs(toOv - fromOv) < 1e-4) continue;

    const bnd = segments[i].endSec;
    const prevRole = segments[i].role;
    const nextRole = segments[i + 1].role;

    let fadeSec = baseFadeSec;
    let preFrac = 0.68; // Default: finish mostly before incoming singer's first syllable

    if (prevRole !== 'instrumental' && nextRole === 'instrumental') {
      // Exiting a singer into a long interlude: glide AFTER their final syllable ends
      fadeSec = Math.min(0.55, baseFadeSec * 1.45);
      preFrac = 0.0;
    } else if (prevRole === 'instrumental' && nextRole !== 'instrumental') {
      // Entering a singer from an interlude: glide BEFORE their first syllable enters
      fadeSec = Math.min(0.48, baseFadeSec * 1.3);
      preFrac = 0.88;
    } else if (prevRole === 'both' || nextRole === 'both') {
      // Symmetric glide into/out of simultaneous overlap
      fadeSec = baseFadeSec * 0.9;
      preFrac = 0.5;
    }

    const maxFadeL = Math.max(0.06, segments[i].durationSec * 0.45);
    const maxFadeR = Math.max(0.06, segments[i + 1].durationSec * 0.45);
    let startSec = bnd - Math.min(fadeSec * preFrac, maxFadeL);
    let endSec = bnd + Math.min(fadeSec * (1 - preFrac), maxFadeR);

    // Ensure non-overlapping with the previous ramp
    const prevRamp = ramps[ramps.length - 1];
    if (prevRamp && startSec < prevRamp.endSec) {
      const mid = 0.5 * (prevRamp.endSec + startSec);
      prevRamp.endSec = Math.max(prevRamp.startSec + 0.04, mid);
      startSec = prevRamp.endSec;
    }

    startSec = clamp(startSec, 0, durationSec);
    endSec = clamp(Math.max(startSec + 0.05, endSec), 0, durationSec);

    ramps.push({
      startSec,
      endSec,
      fromW1,
      toW1,
      fromOv,
      toOv,
    });
  }

  return { initialW1, initialOv, ramps };
}

/**
 * Extracts honest, merged start/stop timestamp spans for every separated instrument stem
 * directly from the measured per-hop RMS envelopes produced across the full song.
 */
export function extractInstrumentSpans(params: {
  stemIds: StemId[];
  hopRmsByStem: Float32Array[];
  hopSec: number;
  durationSec: number;
  maxRangesPerStem?: number;
}): InstrumentCueSpan[] {
  const { stemIds, hopRmsByStem, hopSec, durationSec } = params;
  const maxRanges = params.maxRangesPerStem ?? 16;
  const isShortClip = durationSec < 12;
  const mergeGapFrames = Math.max(2, Math.round((isShortClip ? 0.5 : 1.8) / hopSec));
  const minSpanFrames = Math.max(2, Math.round((isShortClip ? 0.35 : 0.8) / hopSec));

  // Compute global loudest instrument peak so very quiet ghost stems aren't falsely marked 100% active
  let globalPeak = 1e-5;
  for (let s = 0; s < stemIds.length; s++) {
    if (stemIds[s] === 'vocals' || stemIds[s] === 'vocalist_1' || stemIds[s] === 'vocalist_2') continue;
    const arr = hopRmsByStem[s];
    for (let f = 0; f < arr.length; f++) {
      if (arr[f] > globalPeak) globalPeak = arr[f];
    }
  }
  const globalFloor = Math.max(0.004, globalPeak * 0.14);

  const spans: InstrumentCueSpan[] = [];
  for (let s = 0; s < stemIds.length; s++) {
    const stemId = stemIds[s];
    if (stemId === 'vocals' || stemId === 'vocalist_1' || stemId === 'vocalist_2') continue;
    const raw = hopRmsByStem[s];
    if (!raw || raw.length === 0) continue;

    const smoothed = smoothZeroPhase(raw, isShortClip ? 3 : 7);
    let stemPeak = 0;
    for (let f = 0; f < smoothed.length; f++) {
      if (smoothed[f] > stemPeak) stemPeak = smoothed[f];
    }

    const thresh = Math.max(globalFloor, stemPeak * 0.34);
    const merged: Array<{ startF: number; endF: number }> = [];
    for (let f = 0; f < smoothed.length; f++) {
      if (smoothed[f] >= thresh) {
        const prev = merged[merged.length - 1];
        if (prev && f - prev.endF <= mergeGapFrames) {
          prev.endF = f + 1;
        } else {
          merged.push({ startF: f, endF: f + 1 });
        }
      }
    }

    const filtered = merged.filter((r) => r.endF - r.startF >= minSpanFrames);
    let totalActiveFrames = 0;
    const ranges: InstrumentTimeRange[] = filtered.map((r) => {
      totalActiveFrames += r.endF - r.startF;
      return {
        startSec: roundSec(r.startF * hopSec, durationSec),
        endSec: roundSec(r.endF * hopSec, durationSec),
      };
    });

    const totalActiveSec = Number(Math.min(durationSec, totalActiveFrames * hopSec).toFixed(1));
    const activePct = Math.round(clamp((totalActiveSec / Math.max(0.1, durationSec)) * 100, 0, 100));
    const def = BOLLYWOOD_DEFAULT_ROUTING[stemId];
    const targetChannel: 'left' | 'right' | 'center' =
      def.pan <= -12 ? 'left' : def.pan >= 12 ? 'right' : 'center';

    spans.push({
      stemId,
      name: def.name,
      role: def.role,
      targetChannel,
      defaultPan: def.pan,
      activePct,
      totalActiveSec,
      ranges: ranges.slice(0, maxRanges),
    });
  }

  return spans.sort((a, b) => b.activePct - a.activePct);
}
