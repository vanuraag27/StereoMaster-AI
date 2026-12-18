import { spawn } from 'child_process';
import fs from 'fs';
import type { SongRoutingPlan, StemId } from '../src/types/audio.ts';
import { resolveInside } from './audioEngine.ts';
import {
  buildSongRoutingPlan,
  extractInstrumentSpans,
  isNearIntegerMultiple,
  type SongPlanBuildResult,
} from './songPlanner.ts';

export type BaseStemId = Exclude<StemId, 'vocalist_1' | 'vocalist_2'>;

export const BASE_STEM_IDS: BaseStemId[] = [
  'vocals',
  'backing_vocals',
  'tabla',
  'drums',
  'bass',
  'guitar',
  'electric_guitar',
  'piano',
  'flute',
  'violin',
  'other',
];

export const SEPARATION_SR = 44100;
const FFT_SIZE = 4096;
const HALF_FFT = FFT_SIZE >> 1;
const NUM_BINS = HALF_FFT + 1;
const HOP_SIZE = 2048; // 50% overlap (~46.44 ms hop, 10.77 Hz bin resolution, exact sqrt-Hann COLA = 1.0)
const BIN_HZ = SEPARATION_SR / FFT_SIZE;
const PAD_SAMPLES = FFT_SIZE - HOP_SIZE; // 2048 samples for exact COLA at edges
const RING_LEN = 9; // 9 frames centered at offset 4 (~418 ms window for HPSS)
const RING_HALF = RING_LEN >> 1;
const PEAK_BINS = 120;

// Cap very long recordings at 18 minutes (~47M samples) for predictable memory/runtime
const MAX_SEP_SAMPLES = SEPARATION_SR * 60 * 18;

// Precomputed radix-2 FFT tables & sqrt-Hann window (exact COLA: sum(w^2) === 2.0 at 75% overlap)
const COS_TABLE = new Float32Array(HALF_FFT);
const SIN_TABLE = new Float32Array(HALF_FFT);
for (let i = 0; i < HALF_FFT; i++) {
  const angle = (-2 * Math.PI * i) / FFT_SIZE;
  COS_TABLE[i] = Math.cos(angle);
  SIN_TABLE[i] = Math.sin(angle);
}

const BIT_REV = new Uint16Array(FFT_SIZE);
{
  const bits = Math.log2(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    let r = 0;
    let v = i;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (v & 1);
      v >>= 1;
    }
    BIT_REV[i] = r;
  }
}

const SQRT_HANN = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  SQRT_HANN[i] = Math.sqrt(0.5 * (1 - Math.cos((2 * Math.PI * i) / FFT_SIZE)));
}

// Precomputed vocal pitch candidate grid (100..850 Hz, 1/3 semitone spacing = 112 candidates)
const F0_MIN_HZ = 100;
const F0_MAX_HZ = 850;
const F0_GRID: number[] = [];
for (let s = 0; ; s++) {
  const hz = F0_MIN_HZ * Math.pow(2, s / 36);
  if (hz > F0_MAX_HZ) break;
  F0_GRID.push(hz);
}
const NUM_F0 = F0_GRID.length;

// Precompute integer bin indices for harmonics 1..10 of each candidate F0
const MAX_HARM = 10;
const F0_HARM_BINS = new Int16Array(NUM_F0 * MAX_HARM);
const F0_HARM_WEIGHTS = new Float32Array(MAX_HARM);
for (let h = 0; h < MAX_HARM; h++) {
  F0_HARM_WEIGHTS[h] = Math.pow(0.84, h);
}
const F0_HARM_WEIGHT_SUM = new Float32Array(NUM_F0);
for (let g = 0; g < NUM_F0; g++) {
  const hz = F0_GRID[g];
  let wSum = 0;
  for (let h = 0; h < MAX_HARM; h++) {
    const fh = hz * (h + 1);
    const bin = fh <= 4800 ? Math.round(fh / BIN_HZ) : -1;
    const valid = bin >= 2 && bin < NUM_BINS - 5 ? bin : -1;
    F0_HARM_BINS[g * MAX_HARM + h] = valid;
    if (valid >= 0) wSum += F0_HARM_WEIGHTS[h] * (fh <= 3200 ? 1.0 : 0.75);
  }
  F0_HARM_WEIGHT_SUM[g] = Math.max(2.0, wSum);
}

function smoothStep(x: number, edge0: number, edge1: number): number {
  if (edge0 === edge1) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

function bandWindow(hz: number, lo0: number, lo1: number, hi0: number, hi1: number): number {
  return smoothStep(hz, lo0, lo1) * (1 - smoothStep(hz, hi0, hi1));
}

// Precomputed smooth frequency weights for every FFT bin (0..2048)
const BIN_BASS_W = new Float32Array(NUM_BINS);
const BIN_TABLA_W = new Float32Array(NUM_BINS);
const BIN_DRUMS_W = new Float32Array(NUM_BINS);
const BIN_VOCAL_BAND = new Float32Array(NUM_BINS);
const BIN_PIANO_BAND = new Float32Array(NUM_BINS);
const BIN_VIOLIN_BAND = new Float32Array(NUM_BINS);
const BIN_GUITAR_BAND = new Float32Array(NUM_BINS);
const BIN_EGTR_BAND = new Float32Array(NUM_BINS);
const BIN_FLUTE_BAND = new Float32Array(NUM_BINS);
const BIN_BVOX_BAND = new Float32Array(NUM_BINS);
const BIN_OTHER_BAND = new Float32Array(NUM_BINS);

for (let b = 0; b < NUM_BINS; b++) {
  const hz = b * BIN_HZ;
  // Sub/bass + kick/dholak body sits cleanly centered (yields to active low male vocal fundamental via comb)
  BIN_BASS_W[b] = 1 - smoothStep(hz, 82, 138);
  // Percussive crossover (applied above bass): tabla = warm tuned body/bayan/dayan (<0.94 kHz, Left),
  // drums = crisp slap/snare wire/hi-hats/ghungroo/cymbals (>0.54 kHz, Right)
  const tablaW = 1 - smoothStep(hz, 540, 940);
  BIN_TABLA_W[b] = tablaW;
  BIN_DRUMS_W[b] = 1 - tablaW;

  // Vocal harmonic bandwidth (includes low male chest 100 Hz up through female formants & sibilants)
  BIN_VOCAL_BAND[b] = bandWindow(hz, 92, 128, 3400, 5600) + 0.12 * bandWindow(hz, 4600, 5800, 7600, 9200);

  // Complementary melodic/accompaniment band profiles (weighted by timbre, sharpened & normalized to 1)
  // Balanced around 0 dB L/R overall while sharply separating Left (tabla/violin),
  // Center (bass/piano), and Right (guitar/electric guitar/flute/hats).
  BIN_PIANO_BAND[b] = bandWindow(hz, 92, 130, 290, 420);
  BIN_GUITAR_BAND[b] = bandWindow(hz, 240, 350, 1300, 1850);
  BIN_VIOLIN_BAND[b] = bandWindow(hz, 240, 360, 1700, 2500);
  BIN_EGTR_BAND[b] = bandWindow(hz, 680, 960, 2500, 3500);
  BIN_FLUTE_BAND[b] = bandWindow(hz, 950, 1300, 4200, 5600);
  BIN_BVOX_BAND[b] = bandWindow(hz, 320, 480, 2000, 2800);
  BIN_OTHER_BAND[b] = smoothStep(hz, 2800, 3900);
}

export function fftInPlace(re: Float32Array, im: Float32Array, inverse: boolean): void {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = BIT_REV[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = FFT_SIZE / size;
    if (inverse) {
      for (let i = 0; i < FFT_SIZE; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = COS_TABLE[k];
          const wi = -SIN_TABLE[k];
          const idx = i + j + half;
          const tr = wr * re[idx] - wi * im[idx];
          const ti = wr * im[idx] + wi * re[idx];
          re[idx] = re[i + j] - tr;
          im[idx] = im[i + j] - ti;
          re[i + j] += tr;
          im[i + j] += ti;
        }
      }
    } else {
      for (let i = 0; i < FFT_SIZE; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = COS_TABLE[k];
          const wi = SIN_TABLE[k];
          const idx = i + j + half;
          const tr = wr * re[idx] - wi * im[idx];
          const ti = wr * im[idx] + wi * re[idx];
          re[idx] = re[i + j] - tr;
          im[idx] = im[i + j] - ti;
          re[i + j] += tr;
          im[i + j] += ti;
        }
      }
    }
  }
  if (inverse) {
    const invN = 1 / FFT_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

// Optimal 6-comparison median-of-5 (pure scalar registers, zero array writes)
function median5(a: number, b: number, c: number, d: number, e: number): number {
  let t: number;
  if (a > b) { t = a; a = b; b = t; }
  if (c > d) { t = c; c = d; d = t; }
  if (a > c) { t = a; a = c; c = t; t = b; b = d; d = t; }
  if (b > e) { t = b; b = e; e = t; }
  if (b > c) return b < d ? b : d;
  return c < e ? c : e;
}

function createWavHeader(dataByteLength: number, sampleRate: number, channels = 1): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataByteLength, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataByteLength, 40);
  return header;
}

function decodeMono44kPcm(inputPath: string): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        inputPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        String(SEPARATION_SR),
        '-f',
        's16le',
        'pipe:1',
      ],
      { shell: false }
    );
    const maxBytes = MAX_SEP_SAMPLES * 2;
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let errText = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      if (totalBytes < maxBytes) {
        const take = Math.min(chunk.length, maxBytes - totalBytes);
        chunks.push(take === chunk.length ? chunk : chunk.subarray(0, take));
        totalBytes += take;
      }
    });
    proc.stderr.on('data', (d: Buffer) => {
      errText += d.toString();
    });
    proc.on('close', (code) => {
      if (code !== 0 && totalBytes < 4) {
        reject(new Error(`Failed to decode audio for stem separation: ${errText.slice(-240)}`));
        return;
      }
      const combined = Buffer.concat(chunks, totalBytes);
      const count = Math.floor(combined.length / 2);
      const out = new Float32Array(count);
      const scale = 1 / 32768;
      for (let i = 0; i < count; i++) {
        out[i] = combined.readInt16LE(i * 2) * scale;
      }
      resolve(out);
    });
    proc.on('error', reject);
  });
}

export interface HssPitchResult {
  f0Hz: number;
  salience: number;
  secondF0Hz: number;
  secondSalience: number;
}

const SCORE_SCRATCH = new Float32Array(NUM_F0);
const BAND_MIN_BIN = Math.floor(105 / BIN_HZ);
const BAND_MAX_BIN = Math.ceil(4200 / BIN_HZ);

/**
 * Weighted Harmonic Summation pitch detector with local peak-to-valley prominence,
 * odd/even subharmonic suppression, and secondary non-harmonic pitch extraction
 * (for overlapping duet singing).
 */
export function estimateHssPitch(mag: Float32Array, rmsBand: number): HssPitchResult {
  if (rmsBand < 1e-4) {
    return { f0Hz: 0, salience: 0, secondF0Hz: 0, secondSalience: 0 };
  }
  let bestIdx = 0;
  let bestScore = 0;

  for (let g = 0; g < NUM_F0; g++) {
    const baseG = g * MAX_HARM;
    const b1 = F0_HARM_BINS[baseG];
    if (b1 < 2) {
      SCORE_SCRATCH[g] = 0;
      continue;
    }
    const e1 = Math.max(mag[b1 - 1], mag[b1], mag[b1 + 1]);
    let score = 0;
    let oddE = 0;
    let evenE = 0;
    for (let h = 0; h < MAX_HARM; h++) {
      const bh = F0_HARM_BINS[baseG + h];
      if (bh < 0) break;
      const pk = Math.max(mag[bh - 1], mag[bh], mag[bh + 1]);
      const bg = 0.25 * (mag[bh - 4] + mag[bh - 3] + mag[bh + 3] + mag[bh + 4]);
      const excess = pk - bg * 0.58;
      if (excess > 0) {
        const w = F0_HARM_WEIGHTS[h];
        score += w * excess;
        if ((h & 1) === 0) oddE += excess;
        else evenE += excess;
      }
    }
    const oddRatio = oddE / (oddE + evenE + 1e-7);
    // Reject subharmonics (e.g. f0/2 or f0/3) whose odd partials or fundamental are very weak
    if (oddRatio < 0.31) score *= 0.4;
    if (e1 < rmsBand * 0.14) score *= 0.34;
    else if (e1 < rmsBand * 0.26) score *= 0.65;
    const normScore = score / F0_HARM_WEIGHT_SUM[g];
    SCORE_SCRATCH[g] = normScore;
    if (normScore > bestScore) {
      bestScore = normScore;
      bestIdx = g;
    }
  }

  const bestHz = bestScore > 0 ? F0_GRID[bestIdx] : 0;
  const bestSal = bestHz > 0 ? bestScore / (rmsBand * 0.88) : 0;

  // Find strongest independent secondary pitch (residual-guarded: rejects harmonics of bestHz)
  let secondIdx = -1;
  let secondScore = 0;
  if (bestHz > 0 && bestScore > 0) {
    const rawBest = bestScore * F0_HARM_WEIGHT_SUM[bestIdx];
    for (let g = 0; g < NUM_F0; g++) {
      if (SCORE_SCRATCH[g] * F0_HARM_WEIGHT_SUM[g] < rawBest * 0.35) continue;
      const hz = F0_GRID[g];
      if (Math.abs(12 * Math.log2(hz / bestHz)) < 4.5) continue;
      if (isNearIntegerMultiple(hz, bestHz, 0.11)) continue;

      const baseG = g * MAX_HARM;
      let indepScore = 0;
      let indepHits = 0;
      for (let h = 0; h < MAX_HARM; h++) {
        const bh = F0_HARM_BINS[baseG + h];
        if (bh < 0) break;
        const fh = bh * BIN_HZ;
        let collides = false;
        for (let hb = 1; hb <= 8; hb++) {
          if (Math.abs(fh - bestHz * hb) < Math.max(24, 0.04 * bestHz * hb)) {
            collides = true;
            break;
          }
        }
        if (collides) continue;
        const pk = Math.max(mag[bh - 1], mag[bh], mag[bh + 1]);
        const bg = 0.25 * (mag[bh - 4] + mag[bh - 3] + mag[bh + 3] + mag[bh + 4]);
        const excess = pk - bg * 0.68;
        if (excess > rmsBand * 0.28) {
          indepScore += F0_HARM_WEIGHTS[h] * excess;
          indepHits++;
        }
      }
      if (indepHits >= 2 && indepScore > secondScore) {
        secondScore = indepScore;
        secondIdx = g;
      }
    }
  }

  return {
    f0Hz: bestHz,
    salience: bestSal,
    secondF0Hz: secondIdx >= 0 ? F0_GRID[secondIdx] : 0,
    secondSalience: secondIdx >= 0 ? secondScore / (rmsBand * 4.5) : 0,
  };
}

function getPaddedSample(samples: Float32Array, paddedIdx: number): number {
  const srcIdx = paddedIdx - PAD_SAMPLES;
  if (srcIdx < 0 || srcIdx >= samples.length) return 0;
  return samples[srcIdx];
}

function unpackDualRealFft(
  re: Float32Array,
  im: Float32Array,
  r1: Float32Array,
  i1: Float32Array,
  m1: Float32Array,
  r2: Float32Array | null,
  i2: Float32Array | null,
  m2: Float32Array | null
): void {
  r1[0] = re[0];
  i1[0] = 0;
  m1[0] = Math.abs(re[0]);
  r1[HALF_FFT] = re[HALF_FFT];
  i1[HALF_FFT] = 0;
  m1[HALF_FFT] = Math.abs(re[HALF_FFT]);

  if (r2 && i2 && m2) {
    r2[0] = im[0];
    i2[0] = 0;
    m2[0] = Math.abs(im[0]);
    r2[HALF_FFT] = im[HALF_FFT];
    i2[HALF_FFT] = 0;
    m2[HALF_FFT] = Math.abs(im[HALF_FFT]);

    for (let k = 1; k < HALF_FFT; k++) {
      const nk = FFT_SIZE - k;
      const zr = re[k];
      const zi = im[k];
      const zrn = re[nk];
      const zin = im[nk];
      const x1r = 0.5 * (zr + zrn);
      const x1i = 0.5 * (zi - zin);
      const x2r = 0.5 * (zi + zin);
      const x2i = 0.5 * (zrn - zr);
      r1[k] = x1r;
      i1[k] = x1i;
      m1[k] = Math.sqrt(x1r * x1r + x1i * x1i);
      r2[k] = x2r;
      i2[k] = x2i;
      m2[k] = Math.sqrt(x2r * x2r + x2i * x2i);
    }
  } else {
    for (let k = 1; k < HALF_FFT; k++) {
      const nk = FFT_SIZE - k;
      const x1r = 0.5 * (re[k] + re[nk]);
      const x1i = 0.5 * (im[k] - im[nk]);
      r1[k] = x1r;
      i1[k] = x1i;
      m1[k] = Math.sqrt(x1r * x1r + x1i * x1i);
    }
  }
}

function addHarmonicComb(comb: Float32Array, f0Hz: number, gain: number): void {
  if (f0Hz < 90 || gain <= 0) return;
  for (let h = 1; h <= 16; h++) {
    const fh = f0Hz * h;
    if (fh > 5400) break;
    // Focused comb teeth isolate vocal harmonics while leaving between-harmonic valleys for instruments
    const hGain = gain * (fh <= 2800 ? 1.0 : Math.max(0.32, 1 - (fh - 2800) / 4200));
    const sigmaHz = Math.max(20, 0.027 * fh);
    const invTwoSig2 = 1 / (2 * sigmaHz * sigmaHz);
    const bCenter = fh / BIN_HZ;
    const bSpan = Math.ceil((sigmaHz * 2.3) / BIN_HZ);
    const bStart = Math.max(1, Math.floor(bCenter) - bSpan);
    const bEnd = Math.min(NUM_BINS - 1, Math.ceil(bCenter) + bSpan);
    for (let b = bStart; b <= bEnd; b++) {
      const df = b * BIN_HZ - fh;
      const v = hGain * Math.exp(-df * df * invTwoSig2);
      if (v > comb[b]) comb[b] = v;
    }
  }
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export interface SpectralStemResult {
  rmsDbByStem: Record<BaseStemId, number>;
  peaksByStem: Record<BaseStemId, number[]>;
  sampleCount: number;
  planResult: SongPlanBuildResult;
  songPlan: SongRoutingPlan;
}

/**
 * Partition-of-unity STFT stem separator (44.1 kHz, N=4096, hop=1024, 75% sqrt-Hann overlap).
 * At every time-frequency bin, the 11 stem masks sum strictly to 1.0 so panning vocals
 * (or vocalist_1 / vocalist_2) and instruments yields genuine L/R separation with zero
 * redundant midrange copies canceling out the stereo image.
 */
export async function separateStemsSpectral(params: {
  inputPath: string;
  trackStemsDir: string;
}): Promise<SpectralStemResult> {
  const samples = await decodeMono44kPcm(params.inputPath);
  const inputLen = samples.length;
  const paddedLen = inputLen + PAD_SAMPLES * 2;
  const totalFrames = Math.max(1, Math.ceil((paddedLen - FFT_SIZE) / HOP_SIZE) + 1);

  // Pass 1: fast dual-packed full-song forward STFT for global pre-scan & routing plan
  const f0Arr = new Float32Array(totalFrames);
  const salArr = new Float32Array(totalFrames);
  const f0SecArr = new Float32Array(totalFrames);
  const salSecArr = new Float32Array(totalFrames);
  const rmsArr = new Float32Array(totalFrames);
  const flatArr = new Float32Array(totalFrames);
  const hrArr = new Float32Array(totalFrames);
  const centroidArr = new Float32Array(totalFrames);
  const brightArr = new Float32Array(totalFrames);
  const vocalCoreArr = new Float32Array(totalFrames);
  const globalMeanMag = new Float64Array(NUM_BINS);
  let activeMagFrames = 0;

  const fftRe = new Float32Array(FFT_SIZE);
  const fftIm = new Float32Array(FFT_SIZE);
  const tmpR1 = new Float32Array(NUM_BINS);
  const tmpI1 = new Float32Array(NUM_BINS);
  const tmpM1 = new Float32Array(NUM_BINS);
  const tmpR2 = new Float32Array(NUM_BINS);
  const tmpI2 = new Float32Array(NUM_BINS);
  const tmpM2 = new Float32Array(NUM_BINS);

  const bandCount = BAND_MAX_BIN - BAND_MIN_BIN + 1;
  const brightSplitBin = Math.floor(1200 / BIN_HZ);
  const hrMinBin = Math.floor(135 / BIN_HZ);
  const hrMaxBin = Math.ceil(3600 / BIN_HZ);
  const wideMinBin = Math.max(1, Math.floor(40 / BIN_HZ));
  const wideMaxBin = Math.min(NUM_BINS - 1, Math.ceil(6500 / BIN_HZ));
  const coreMinBin = Math.floor(380 / BIN_HZ);
  const coreMaxBin = Math.ceil(1350 / BIN_HZ);

  const analyzeFrameMag = (frameIdx: number, mag: Float32Array) => {
    let sumSq = 0;
    let hiSq = 0;
    let logSum = 0;
    let centNum = 0;
    let centDen = 0;
    for (let b = BAND_MIN_BIN; b <= BAND_MAX_BIN; b++) {
      const m = mag[b];
      const m2 = m * m;
      sumSq += m2;
      if (b >= brightSplitBin) hiSq += m2;
      logSum += Math.log(m + 1e-6);
      centNum += b * BIN_HZ * m;
      centDen += m;
    }
    let wideSq = 1e-9;
    let coreSq = 0;
    for (let b = wideMinBin; b <= wideMaxBin; b++) {
      const m2 = mag[b] * mag[b];
      wideSq += m2;
      if (b >= coreMinBin && b <= coreMaxBin) coreSq += m2;
    }
    const rmsBand = Math.sqrt(sumSq / bandCount);
    rmsArr[frameIdx] = rmsBand;
    flatArr[frameIdx] = rmsBand > 1e-5 ? Math.exp(logSum / bandCount) / rmsBand : 1;
    centroidArr[frameIdx] = centDen > 1e-6 ? centNum / centDen : 0;
    brightArr[frameIdx] = sumSq > 1e-9 ? Math.sqrt(hiSq / sumSq) : 0;
    vocalCoreArr[frameIdx] = coreSq / wideSq;

    if (rmsBand > 1e-3) {
      for (let b = 0; b < NUM_BINS; b++) globalMeanMag[b] += mag[b];
      activeMagFrames++;
      const res = estimateHssPitch(mag, rmsBand);
      f0Arr[frameIdx] = res.f0Hz;
      salArr[frameIdx] = res.salience;
      f0SecArr[frameIdx] = res.secondF0Hz;
      salSecArr[frameIdx] = res.secondSalience;

      if (res.f0Hz > 0) {
        let harmE = 0;
        let totE = 1e-9;
        for (let b = hrMinBin; b <= hrMaxBin; b++) {
          const m2 = mag[b] * mag[b];
          totE += m2;
          const hz = b * BIN_HZ;
          const k1 = Math.max(1, Math.round(hz / res.f0Hz));
          if (Math.abs(hz - k1 * res.f0Hz) <= Math.max(20, 0.025 * k1 * res.f0Hz)) {
            harmE += m2;
          }
        }
        hrArr[frameIdx] = harmE / totE;
      }
    }
  };

  for (let f = 0; f < totalFrames; f += 2) {
    const off1 = f * HOP_SIZE;
    const hasSecond = f + 1 < totalFrames;
    const off2 = (f + 1) * HOP_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      const w = SQRT_HANN[i];
      fftRe[i] = getPaddedSample(samples, off1 + i) * w;
      fftIm[i] = hasSecond ? getPaddedSample(samples, off2 + i) * w : 0;
    }
    fftInPlace(fftRe, fftIm, false);
    if (hasSecond) {
      unpackDualRealFft(fftRe, fftIm, tmpR1, tmpI1, tmpM1, tmpR2, tmpI2, tmpM2);
      analyzeFrameMag(f, tmpM1);
      analyzeFrameMag(f + 1, tmpM2);
    } else {
      unpackDualRealFft(fftRe, fftIm, tmpR1, tmpI1, tmpM1, null, null, null);
      analyzeFrameMag(f, tmpM1);
    }
    // Yield periodically so HTTP health checks and API requests never freeze during long songs
    if ((f & 63) === 62) {
      await yieldEventLoop();
    }
  }

  if (activeMagFrames > 0) {
    const invAct = 1 / activeMagFrames;
    for (let b = 0; b < NUM_BINS; b++) globalMeanMag[b] *= invAct;
  }

  // Global pre-plan across the full fixed track length before emitting a single stem sample
  const hopSec = HOP_SIZE / SEPARATION_SR;
  const durationSec = inputLen / SEPARATION_SR;
  const planResult = buildSongRoutingPlan({
    totalFrames,
    hopSec,
    durationSec,
    rmsBand: rmsArr,
    flatness: flatArr,
    f0Raw: f0Arr,
    salience: salArr,
    secondF0: f0SecArr,
    secondSalience: salSecArr,
    harmRatio: hrArr,
    centroidHz: centroidArr,
    brightRatio: brightArr,
    vocalCoreRatio: vocalCoreArr,
    mode: 'full_mix',
  });
  const { vadPlan, f0Guided } = planResult;
  const isDuetPlan = planResult.plan.detectedType === 'duet';
  const isBothFrame = new Uint8Array(totalFrames);
  for (const seg of planResult.plan.vocalSegments) {
    if (seg.role === 'both') {
      const sF = Math.max(0, Math.floor(seg.startSec / hopSec));
      const eF = Math.min(totalFrames, Math.ceil(seg.endSec / hopSec));
      for (let f = sF; f < eF; f++) isBothFrame[f] = 1;
    }
  }

  // Pass 2: Streaming STFT synthesis guided by the locked full-song cue plan
  const numStems = BASE_STEM_IDS.length; // 11
  const FLUSH_HOPS = 16; // 16 * 2048 * 2 = 64 KB batched writes per stem
  const streams: fs.WriteStream[] = [];
  const wavPaths: string[] = [];
  const olaBufs: Float32Array[] = [];
  const pcmOutBufs: Buffer[] = [];
  const pcmOutOffsets = new Int32Array(numStems);
  const sumSqByIdx = new Float64Array(numStems);
  const hopRmsByStem: Float32Array[] = [];
  const peaksByIdx: number[][] = [];
  const masks: Float32Array[] = [];
  const prevMasks: Float32Array[] = [];

  for (let s = 0; s < numStems; s++) {
    const wp = resolveInside(params.trackStemsDir, `${BASE_STEM_IDS[s]}.wav`);
    wavPaths.push(wp);
    const ws = fs.createWriteStream(wp);
    ws.write(createWavHeader(inputLen * 2, SEPARATION_SR, 1));
    streams.push(ws);
    olaBufs.push(new Float32Array(FFT_SIZE));
    pcmOutBufs.push(Buffer.allocUnsafe(HOP_SIZE * 2 * FLUSH_HOPS));
    hopRmsByStem.push(new Float32Array(totalFrames));
    peaksByIdx.push(new Array<number>(PEAK_BINS).fill(0));
    masks.push(new Float32Array(NUM_BINS));
    const pm = new Float32Array(NUM_BINS);
    pm.fill(1 / numStems);
    prevMasks.push(pm);
  }

  // Ring buffer for HPSS (re/im/mag)
  const ringRe: Float32Array[] = [];
  const ringIm: Float32Array[] = [];
  const ringMag: Float32Array[] = [];
  for (let r = 0; r < RING_LEN; r++) {
    ringRe.push(new Float32Array(NUM_BINS));
    ringIm.push(new Float32Array(NUM_BINS));
    ringMag.push(new Float32Array(NUM_BINS));
  }

  // Slow asymmetric background tracker (~1.4s): rises slowly on sustained chords/strings, tracks orchestral floor
  const bgSlow = new Float32Array(NUM_BINS);
  const comb = new Float32Array(NUM_BINS);

  // Pairwise synthesis cache for dual-real complex IFFT
  const ifftRe = new Float32Array(FFT_SIZE);
  const ifftIm = new Float32Array(FFT_SIZE);

  let emittedPaddedSamples = 0;
  let writtenSamples = 0;
  const estTotal = Math.max(PEAK_BINS, inputLen);

  // Pre-fill ring with frames 0..RING_HALF-1 (with virtual zeros before frame 0)
  const computeFrameInto = (frameIdx: number, slot: number) => {
    if (frameIdx < 0 || frameIdx >= totalFrames) {
      ringRe[slot].fill(0);
      ringIm[slot].fill(0);
      ringMag[slot].fill(0);
      return;
    }
    const off = frameIdx * HOP_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      fftRe[i] = getPaddedSample(samples, off + i) * SQRT_HANN[i];
      fftIm[i] = 0;
    }
    fftInPlace(fftRe, fftIm, false);
    const rr = ringRe[slot];
    const ri = ringIm[slot];
    const rm = ringMag[slot];
    for (let k = 0; k < NUM_BINS; k++) {
      const a = fftRe[k];
      const b = fftIm[k];
      rr[k] = a;
      ri[k] = b;
      rm[k] = Math.sqrt(a * a + b * b);
    }
  };

  // Load initial lookahead frames into ring slots [RING_HALF .. RING_LEN-1]
  for (let k = 0; k < RING_HALF; k++) {
    computeFrameInto(k, RING_HALF + k);
  }

  const mVoc = masks[0];
  const mBvox = masks[1];
  const mTabla = masks[2];
  const mDrums = masks[3];
  const mBass = masks[4];
  const mGuitar = masks[5];
  const mEgtr = masks[6];
  const mPiano = masks[7];
  const mFlute = masks[8];
  const mViolin = masks[9];
  const mOther = masks[10];

  const writeBackpressure = async () => {
    for (let s = 0; s < numStems; s++) {
      if (streams[s].writableNeedDrain) {
        await new Promise<void>((res) => streams[s].once('drain', res));
      }
    }
  };

  for (let f = 0; f < totalFrames; f++) {
    // Load newest lookahead frame f + RING_HALF
    const loadSlot = (f + RING_LEN - 1) % RING_LEN;
    computeFrameInto(f + RING_HALF, loadSlot);

    const cSlot = (f + RING_HALF) % RING_LEN;
    const cRe = ringRe[cSlot];
    const cIm = ringIm[cSlot];
    const cMag = ringMag[cSlot];

    // Seed background estimate from full-song average on frame 0 (no cold-start drift at t=0)
    if (f === 0) {
      if (activeMagFrames > 0) {
        for (let b = 0; b < NUM_BINS; b++) bgSlow[b] = globalMeanMag[b] * 0.85;
      } else {
        for (let b = 0; b < NUM_BINS; b++) bgSlow[b] = cMag[b] * 0.65;
      }
    } else {
      for (let b = 0; b < NUM_BINS; b++) {
        const m = cMag[b];
        const prev = bgSlow[b];
        const alpha = m > prev ? 0.026 : 0.034;
        bgSlow[b] = prev + alpha * (m - prev);
      }
    }

    // Build harmonic comb around the plan-guided vocal pitch (and secondary pitch during planned overlaps)
    comb.fill(0);
    const vad = vadPlan[f];
    if (vad > 0.03) {
      addHarmonicComb(comb, f0Guided[f], 1.0);
      if (
        isBothFrame[f] === 1 &&
        f0SecArr[f] > 0 &&
        salSecArr[f] >= salArr[f] * 0.36 &&
        salSecArr[f] >= 0.85
      ) {
        addHarmonicComb(comb, f0SecArr[f], 0.92);
      } else if (
        !isDuetPlan &&
        f0SecArr[f] > 0 &&
        salSecArr[f] >= salArr[f] * 0.62 &&
        salSecArr[f] >= 1.45
      ) {
        addHarmonicComb(comb, f0SecArr[f], 0.72);
      }
    }

    // 5 strided time slots spanning [f - 4 .. f + 4] (~371 ms at 46.4 ms hop)
    const t0 = ringMag[(cSlot - 4 + RING_LEN) % RING_LEN];
    const t1 = ringMag[(cSlot - 2 + RING_LEN) % RING_LEN];
    const t2 = cMag;
    const t3 = ringMag[(cSlot + 2) % RING_LEN];
    const t4 = ringMag[(cSlot + 4) % RING_LEN];

    for (let b = 0; b < NUM_BINS; b++) {
      const m = cMag[b];
      // 1. Fast 5-tap strided HPSS (temporal vs frequency median)
      const hMed = median5(t0[b], t1[b], t2[b], t3[b], t4[b]);
      const pMed = median5(
        cMag[b > 8 ? b - 8 : 0],
        cMag[b > 4 ? b - 4 : 0],
        m,
        cMag[b + 4 < NUM_BINS ? b + 4 : NUM_BINS - 1],
        cMag[b + 8 < NUM_BINS ? b + 8 : NUM_BINS - 1]
      );
      const p2 = pMed * pMed;
      const hBias = hMed * 1.24;
      const h2 = hBias * hBias;
      const perc = p2 / (p2 + h2 + 1e-12);
      const harm = 1 - perc;

      // 2. Center sub-bass & kick BEFORE HPSS (yield to active low male vocal fundamental when comb hits)
      const cVal = comb[b];
      const wBass = BIN_BASS_W[b] * (1 - 0.84 * cVal * vad);
      const aboveBass = 1 - wBass;

      // 3. Percussive split (tabla body Left vs crisp drums/hats/ghungroo Right)
      const percPart = aboveBass * perc;
      const wTabla = percPart * BIN_TABLA_W[b];
      const wDrums = percPart * BIN_DRUMS_W[b];
      const rem = aboveBass * harm;

      // 4. Vocal vs Melodic Accompaniment split
      // Focused harmonic-comb teeth isolate vocals while leaving between-harmonic valleys to instruments
      const bg = bgSlow[b];
      const fgRatio = m > 1e-7 ? Math.max(0, m - 0.88 * bg) / (m + 1e-7) : 0;
      const rawVoxFrac =
        BIN_VOCAL_BAND[b] * vad * (0.96 * cVal + 0.34 * fgRatio * (1 - cVal));
      const voxFrac = rawVoxFrac > 0.96 ? 0.96 : rawVoxFrac;
      const wVox = rem * voxFrac;
      const inst = rem - wVox;

      // 5. Melodic accompaniment sub-partition (sustained vs plucked vs pure tonal)
      // Clamped sustained factor + smoother masks keep guitar/violin anchored instead of fluttering on syllables
      const rawSustained = m > 1e-7 ? Math.min(1, (bg * 1.05) / (m + 1e-7)) : 0.5;
      const sustained = rawSustained < 0.22 ? 0.22 : rawSustained > 0.78 ? 0.78 : rawSustained;
      const plucked = 1 - sustained;
      const nbAvg =
        0.5 *
        (cMag[b > 3 ? b - 3 : 0] + cMag[b + 3 < NUM_BINS ? b + 3 : NUM_BINS - 1]);
      const tonality = m > 1e-7 ? Math.max(0, m - nbAvg) / (m + 1e-7) : 0;

      const sPiano = BIN_PIANO_BAND[b] * (0.45 + 0.55 * sustained) + 0.02 * (1 - BIN_OTHER_BAND[b]);
      const sViolin = BIN_VIOLIN_BAND[b] * (0.36 + 0.48 * sustained);
      const sGuitar = BIN_GUITAR_BAND[b] * (0.44 + 0.58 * plucked);
      const sEgtr = BIN_EGTR_BAND[b] * (0.4 + 0.56 * plucked) * (1 - 0.42 * tonality);
      const sFlute = BIN_FLUTE_BAND[b] * (0.4 + 0.6 * tonality);
      const sBvox = BIN_BVOX_BAND[b] * 0.14 * (1 - tonality) * (0.4 + 0.6 * sustained);
      const sOther = BIN_OTHER_BAND[b];

      const rPiano = sPiano * sPiano;
      const rViolin = sViolin * sViolin;
      const rGuitar = sGuitar * sGuitar;
      const rEgtr = sEgtr * sEgtr;
      const rFlute = sFlute * sFlute;
      const rBvox = sBvox * sBvox;
      const rOther = sOther * sOther;

      const rSum = rPiano + rViolin + rGuitar + rEgtr + rFlute + rBvox + rOther;
      const instScale = inst / (rSum + 1e-12);

      // Temporally smooth raw masks (snappy percussion, rock-steady tonal instruments) & renormalize to 1.0
      const smVoc = f === 0 ? 0 : 0.48;
      const smInst = f === 0 ? 0 : 0.62;
      const smPerc = f === 0 ? 0 : 0.24;
      const nv0 = prevMasks[0][b] * smVoc + wVox * (1 - smVoc);
      const nv1 = prevMasks[1][b] * smInst + rBvox * instScale * (1 - smInst);
      const nv2 = prevMasks[2][b] * smPerc + wTabla * (1 - smPerc);
      const nv3 = prevMasks[3][b] * smPerc + wDrums * (1 - smPerc);
      const nv4 = prevMasks[4][b] * smInst + wBass * (1 - smInst);
      const nv5 = prevMasks[5][b] * smInst + rGuitar * instScale * (1 - smInst);
      const nv6 = prevMasks[6][b] * smInst + rEgtr * instScale * (1 - smInst);
      const nv7 = prevMasks[7][b] * smInst + rPiano * instScale * (1 - smInst);
      const nv8 = prevMasks[8][b] * smInst + rFlute * instScale * (1 - smInst);
      const nv9 = prevMasks[9][b] * smInst + rViolin * instScale * (1 - smInst);
      const nv10 = prevMasks[10][b] * smInst + rOther * instScale * (1 - smInst);

      const invNorm =
        1 / (nv0 + nv1 + nv2 + nv3 + nv4 + nv5 + nv6 + nv7 + nv8 + nv9 + nv10 + 1e-12);
      mVoc[b] = prevMasks[0][b] = nv0 * invNorm;
      mBvox[b] = prevMasks[1][b] = nv1 * invNorm;
      mTabla[b] = prevMasks[2][b] = nv2 * invNorm;
      mDrums[b] = prevMasks[3][b] = nv3 * invNorm;
      mBass[b] = prevMasks[4][b] = nv4 * invNorm;
      mGuitar[b] = prevMasks[5][b] = nv5 * invNorm;
      mEgtr[b] = prevMasks[6][b] = nv6 * invNorm;
      mPiano[b] = prevMasks[7][b] = nv7 * invNorm;
      mFlute[b] = prevMasks[8][b] = nv8 * invNorm;
      mViolin[b] = prevMasks[9][b] = nv9 * invNorm;
      mOther[b] = prevMasks[10][b] = nv10 * invNorm;
    }

    // Synthesize 2 real stems per complex IFFT (6 IFFTs total instead of 11)
    for (let s = 0; s < numStems; s += 2) {
      const mk1 = masks[s];
      const hasPair = s + 1 < numStems;
      if (hasPair) {
        const mk2 = masks[s + 1];
        ifftRe[0] = mk1[0] * cRe[0];
        ifftIm[0] = mk2[0] * cRe[0];
        ifftRe[HALF_FFT] = mk1[HALF_FFT] * cRe[HALF_FFT];
        ifftIm[HALF_FFT] = mk2[HALF_FFT] * cRe[HALF_FFT];
        for (let k = 1; k < HALF_FFT; k++) {
          const nk = FFT_SIZE - k;
          const rk = cRe[k];
          const ik = cIm[k];
          const a1 = mk1[k] * rk;
          const b1 = mk1[k] * ik;
          const a2 = mk2[k] * rk;
          const b2 = mk2[k] * ik;
          ifftRe[k] = a1 - b2;
          ifftIm[k] = b1 + a2;
          ifftRe[nk] = a1 + b2;
          ifftIm[nk] = a2 - b1;
        }
        fftInPlace(ifftRe, ifftIm, true);
        const ola1 = olaBufs[s];
        const ola2 = olaBufs[s + 1];
        for (let i = 0; i < FFT_SIZE; i++) {
          const w = SQRT_HANN[i]; // sum(sqrt-Hann^2) === 1.0 identically at 50% overlap
          ola1[i] += ifftRe[i] * w;
          ola2[i] += ifftIm[i] * w;
        }
      } else {
        ifftRe[0] = mk1[0] * cRe[0];
        ifftIm[0] = 0;
        ifftRe[HALF_FFT] = mk1[HALF_FFT] * cRe[HALF_FFT];
        ifftIm[HALF_FFT] = 0;
        for (let k = 1; k < HALF_FFT; k++) {
          const nk = FFT_SIZE - k;
          const a1 = mk1[k] * cRe[k];
          const b1 = mk1[k] * cIm[k];
          ifftRe[k] = a1;
          ifftIm[k] = b1;
          ifftRe[nk] = a1;
          ifftIm[nk] = -b1;
        }
        fftInPlace(ifftRe, ifftIm, true);
        const ola1 = olaBufs[s];
        for (let i = 0; i < FFT_SIZE; i++) {
          ola1[i] += ifftRe[i] * SQRT_HANN[i];
        }
      }
    }

    // Flush the oldest HOP_SIZE completed samples (trimming exact leading/trailing padding)
    const hopStart = emittedPaddedSamples;
    const hopEnd = hopStart + HOP_SIZE;
    const validStart = Math.max(hopStart, PAD_SAMPLES);
    const validEnd = Math.min(hopEnd, PAD_SAMPLES + inputLen);

    if (validEnd > validStart) {
      const localStart = validStart - hopStart;
      const localCount = validEnd - validStart;
      const hopIdx = Math.min(totalFrames - 1, Math.floor(writtenSamples / HOP_SIZE));
      for (let s = 0; s < numStems; s++) {
        const ola = olaBufs[s];
        const outBuf = pcmOutBufs[s];
        let byteOff = pcmOutOffsets[s];
        const peaks = peaksByIdx[s];
        let sq = sumSqByIdx[s];
        let hopSq = 0;
        for (let i = 0; i < localCount; i++) {
          let v = ola[localStart + i];
          if (v > 1) v = 1;
          else if (v < -1) v = -1;
          outBuf.writeInt16LE(Math.round(v * 32767), byteOff);
          byteOff += 2;
          const v2 = v * v;
          sq += v2;
          hopSq += v2;
          const bin = Math.min(PEAK_BINS - 1, Math.floor(((writtenSamples + i) / estTotal) * PEAK_BINS));
          const av = v < 0 ? -v : v;
          if (av > peaks[bin]) peaks[bin] = av;
        }
        sumSqByIdx[s] = sq;
        hopRmsByStem[s][hopIdx] = Math.sqrt(hopSq / localCount);
        if (byteOff >= outBuf.length - HOP_SIZE * 2) {
          streams[s].write(Buffer.from(outBuf.subarray(0, byteOff)));
          byteOff = 0;
        }
        pcmOutOffsets[s] = byteOff;
      }
      writtenSamples += localCount;
    }

    // Shift OLA buffers left by HOP_SIZE
    for (let s = 0; s < numStems; s++) {
      const ola = olaBufs[s];
      ola.copyWithin(0, HOP_SIZE);
      ola.fill(0, FFT_SIZE - HOP_SIZE);
    }
    emittedPaddedSamples += HOP_SIZE;

    if ((f & 31) === 31) {
      await writeBackpressure();
    }
    // Always yield back to the I/O phase periodically so Node never blocks health checks or requests
    if ((f & 7) === 7) {
      await yieldEventLoop();
    }
  }

  // Flush any buffered PCM bytes before final header patch
  for (let s = 0; s < numStems; s++) {
    if (pcmOutOffsets[s] > 0) {
      streams[s].write(Buffer.from(pcmOutBufs[s].subarray(0, pcmOutOffsets[s])));
      pcmOutOffsets[s] = 0;
    }
  }

  // Pad any remaining tail samples if rounding left <1 hop short
  if (writtenSamples < inputLen) {
    const remCount = inputLen - writtenSamples;
    const zero = Buffer.alloc(remCount * 2);
    for (let s = 0; s < numStems; s++) {
      streams[s].write(zero);
    }
    writtenSamples += remCount;
  }

  // Wait for all streams to finish flushing
  await Promise.all(
    streams.map(
      (ws) =>
        new Promise<void>((res, rej) => {
          ws.end();
          if (ws.writableFinished) res();
          else {
            ws.once('finish', res);
            ws.once('error', rej);
          }
        })
    )
  );

  // Patch final WAV header lengths
  const finalHeader = createWavHeader(writtenSamples * 2, SEPARATION_SR, 1);
  for (let s = 0; s < numStems; s++) {
    const fd = fs.openSync(wavPaths[s], 'r+');
    try {
      fs.writeSync(fd, finalHeader, 0, 44, 0);
    } finally {
      fs.closeSync(fd);
    }
  }

  const rmsDbByStem = {} as Record<BaseStemId, number>;
  const peaksByStem = {} as Record<BaseStemId, number[]>;
  const denom = Math.max(1, writtenSamples);
  for (let s = 0; s < numStems; s++) {
    const id = BASE_STEM_IDS[s];
    const rms = Math.sqrt(sumSqByIdx[s] / denom);
    rmsDbByStem[id] = rms <= 1e-5 ? -80 : Number(Math.max(-80, 20 * Math.log10(rms)).toFixed(2));
    peaksByStem[id] = peaksByIdx[s].map((p) => Number(Math.min(1, p).toFixed(4)));
  }

  const numValidHops = Math.min(totalFrames, Math.max(1, Math.ceil(writtenSamples / HOP_SIZE)));
  planResult.plan.instrumentSpans = extractInstrumentSpans({
    stemIds: BASE_STEM_IDS,
    hopRmsByStem: hopRmsByStem.map((arr) => arr.subarray(0, numValidHops)),
    hopSec,
    durationSec: writtenSamples / SEPARATION_SR,
  });

  return {
    rmsDbByStem,
    peaksByStem,
    sampleCount: writtenSamples,
    planResult,
    songPlan: planResult.plan,
  };
}
