import { execFile, spawn } from 'child_process';
import fs from 'fs';
import { promisify } from 'util';
import type {
  SongRoutingPlan,
  StemChannel,
  VocalCueSegment,
  VocalRoutingAnalysis,
  VocalTimelineBin,
} from '../src/types/audio.ts';
import { BOLLYWOOD_DEFAULT_ROUTING } from '../src/types/audio.ts';
import { assertSafeId, resolveInside } from './audioEngine.ts';
import {
  SONG_PLAN_VERSION,
  buildSongRoutingPlan,
  compileVocalEnvelope,
  isNearIntegerMultiple,
  type CompiledVocalEnvelope,
  type SongPlanBuildResult,
} from './songPlanner.ts';

const execFileAsync = promisify(execFile);

// 22050 Hz with 2048-point FFT gives 10.77 Hz bin resolution and ~46.4 ms hop (1024 samples)
const ANALYSIS_SR = 22050;
const FFT_SIZE = 2048;
const HALF_FFT = FFT_SIZE >> 1;
const NUM_BINS = HALF_FFT + 1;
const HOP_SAMPLES = 1024; // ~46.44 ms hop (~21.53 frames/sec)
const HOP_SEC = HOP_SAMPLES / ANALYSIS_SR;
const BIN_HZ = ANALYSIS_SR / FFT_SIZE;
const MIN_F0_HZ = 100;
const MAX_F0_HZ = 850; // Covers male baritone/tenor AND high female soprano (e.g. Lata up to ~800 Hz)
const MAX_ANALYSIS_BYTES = ANALYSIS_SR * 1080 * 4; // cap at 18 min
const OUTPUT_SR = 44100;
const TIMELINE_BINS = 80;
const VOCAL_SPLIT_VERSION = 6;

// Precomputed 2048-point radix-2 FFT tables & Hann window
const COS_T = new Float32Array(HALF_FFT);
const SIN_T = new Float32Array(HALF_FFT);
for (let i = 0; i < HALF_FFT; i++) {
  COS_T[i] = Math.cos((-2 * Math.PI * i) / FFT_SIZE);
  SIN_T[i] = Math.sin((-2 * Math.PI * i) / FFT_SIZE);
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
const HANN_WIN = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  HANN_WIN[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / FFT_SIZE));
}

// 1/3-semitone pitch grid (100..850 Hz)
const F0_GRID: number[] = [];
for (let s = 0; ; s++) {
  const hz = MIN_F0_HZ * Math.pow(2, s / 36);
  if (hz > MAX_F0_HZ) break;
  F0_GRID.push(hz);
}
const NUM_F0 = F0_GRID.length;
const MAX_HARM = 10;
const HARM_BINS = new Int16Array(NUM_F0 * MAX_HARM);
const HARM_W = new Float32Array(MAX_HARM);
for (let h = 0; h < MAX_HARM; h++) HARM_W[h] = Math.pow(0.84, h);
const HARM_W_SUM = new Float32Array(NUM_F0);
for (let g = 0; g < NUM_F0; g++) {
  const hz = F0_GRID[g];
  let wSum = 0;
  for (let h = 0; h < MAX_HARM; h++) {
    const fh = hz * (h + 1);
    const bin = fh <= 4800 ? Math.round(fh / BIN_HZ) : -1;
    const valid = bin >= 2 && bin < NUM_BINS - 5 ? bin : -1;
    HARM_BINS[g * MAX_HARM + h] = valid;
    if (valid >= 0) wSum += HARM_W[h] * (fh <= 3200 ? 1.0 : 0.75);
  }
  HARM_W_SUM[g] = Math.max(2.0, wSum);
}


interface VocalSplitCache {
  analysis: VocalRoutingAnalysis;
  duetStems: StemChannel[];
  centerBlendOverlaps: boolean;
  version: number;
}

function fft2048(re: Float32Array, im: Float32Array): void {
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
    for (let i = 0; i < FFT_SIZE; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const wr = COS_T[k];
        const wi = SIN_T[k];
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

function decodeMonoFloat32(wavPath: string, sampleRate: number): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        wavPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        String(sampleRate),
        '-af',
        'highpass=f=85:poles=2,lowpass=f=6000:poles=2',
        '-f',
        'f32le',
        'pipe:1',
      ],
      { shell: false }
    );
    const chunks: Buffer[] = [];
    let total = 0;
    let errText = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      if (total < MAX_ANALYSIS_BYTES) {
        const remaining = MAX_ANALYSIS_BYTES - total;
        chunks.push(chunk.length <= remaining ? chunk : chunk.subarray(0, remaining));
        total += Math.min(chunk.length, remaining);
      }
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      errText += chunk.toString();
    });
    proc.on('close', (code) => {
      if (code !== 0 && total < 16) {
        reject(new Error(`Failed to decode vocal track for analysis: ${errText.slice(-240)}`));
        return;
      }
      const buf = Buffer.concat(chunks, total);
      const count = Math.floor(buf.length / 4);
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        out[i] = buf.readFloatLE(i * 4);
      }
      resolve(out);
    });
    proc.on('error', reject);
  });
}


const SCORE_BUF = new Float32Array(NUM_F0);
const BAND_LO = Math.floor(105 / BIN_HZ);
const BAND_HI = Math.ceil(4200 / BIN_HZ);

function computeHssFrame(mag: Float32Array, rmsBand: number): {
  f0Hz: number;
  salience: number;
  secondF0Hz: number;
  secondSalience: number;
} {
  if (rmsBand < 1e-4) {
    return { f0Hz: 0, salience: 0, secondF0Hz: 0, secondSalience: 0 };
  }
  let bestIdx = -1;
  let bestScore = 0;

  for (let g = 0; g < NUM_F0; g++) {
    const base = g * MAX_HARM;
    const b1 = HARM_BINS[base];
    if (b1 < 2) {
      SCORE_BUF[g] = 0;
      continue;
    }
    const e1 = Math.max(mag[b1 - 1], mag[b1], mag[b1 + 1]);
    let score = 0;
    let oddE = 0;
    let evenE = 0;
    for (let h = 0; h < MAX_HARM; h++) {
      const bh = HARM_BINS[base + h];
      if (bh < 0) break;
      const pk = Math.max(mag[bh - 1], mag[bh], mag[bh + 1]);
      const bg = 0.25 * (mag[bh - 4] + mag[bh - 3] + mag[bh + 3] + mag[bh + 4]);
      const excess = pk - bg * 0.6;
      if (excess > 0) {
        const w = HARM_W[h];
        score += w * excess;
        if ((h & 1) === 0) oddE += excess;
        else evenE += excess;
      }
    }
    const oddRatio = oddE / (oddE + evenE + 1e-7);
    if (oddRatio < 0.31) score *= 0.4;
    if (e1 < rmsBand * 0.14) score *= 0.34;
    else if (e1 < rmsBand * 0.24) score *= 0.65;
    const normScore = score / HARM_W_SUM[g];
    SCORE_BUF[g] = normScore;
    if (normScore > bestScore) {
      bestScore = normScore;
      bestIdx = g;
    }
  }

  const bestHz = bestIdx >= 0 ? F0_GRID[bestIdx] : 0;
  const bestSal = bestIdx >= 0 ? bestScore / (rmsBand * 0.88) : 0;

  // Compute residual-guarded secondary pitch (rejecting harmonics of bestHz)
  let secondIdx = -1;
  let secondScore = 0;
  if (bestHz > 0 && bestScore > 0) {
    const rawBest = bestScore * HARM_W_SUM[bestIdx];
    for (let g = 0; g < NUM_F0; g++) {
      if (SCORE_BUF[g] * HARM_W_SUM[g] < rawBest * 0.35) continue;
      const hz = F0_GRID[g];
      if (Math.abs(12 * Math.log2(hz / bestHz)) < 4.5) continue;
      if (isNearIntegerMultiple(hz, bestHz, 0.11)) continue;

      // Re-score excluding bins that overlap bestHz's harmonics 1..8
      const base = g * MAX_HARM;
      let indepScore = 0;
      let indepHits = 0;
      for (let h = 0; h < MAX_HARM; h++) {
        const bh = HARM_BINS[base + h];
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
          indepScore += HARM_W[h] * excess;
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

async function writeSplitVocalWavs(params: {
  vocalsWavPath: string;
  v1WavPath: string;
  v2WavPath: string;
  envelope: CompiledVocalEnvelope;
  durationSec: number;
  centerBlendOverlaps: boolean;
  crossoverHz: number;
  peakBins?: number;
}): Promise<{
  v1RmsDb: number;
  v2RmsDb: number;
  v1Peaks: number[];
  v2Peaks: number[];
}> {
  const bins = params.peakBins ?? 120;
  const { ramps } = params.envelope;

  // Complementary 2-stage low/high crossover (low + high === x identically) used only when
  // centerBlendOverlaps is switched OFF during simultaneous overlapping singing
  const rc = 1 / (2 * Math.PI * Math.max(180, Math.min(820, params.crossoverHz)));
  const dt = 1 / OUTPUT_SR;
  const lpAlpha = dt / (rc + dt);

  const out1 = fs.createWriteStream(params.v1WavPath);
  const out2 = fs.createWriteStream(params.v2WavPath);
  out1.write(createWavHeader(0, OUTPUT_SR, 1));
  out2.write(createWavHeader(0, OUTPUT_SR, 1));

  let rampIdx = 0;
  let curW1 = params.envelope.initialW1;
  let curOv = params.envelope.initialOv;
  let lp1 = 0;
  let lp2 = 0;
  let sampleIdx = 0;
  let dataBytes = 0;
  let leftoverByte: number | null = null;

  let v1SumSq = 0;
  let v2SumSq = 0;
  const v1Peaks = new Array<number>(bins).fill(0);
  const v2Peaks = new Array<number>(bins).fill(0);
  const estTotalSamples = Math.max(bins, Math.round(Math.max(0.1, params.durationSec) * OUTPUT_SR));
  const halfPi = Math.PI * 0.5;

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      ['-v', 'error', '-i', params.vocalsWavPath, '-vn', '-ac', '1', '-ar', String(OUTPUT_SR), '-f', 's16le', 'pipe:1'],
      { shell: false }
    );
    let errText = '';

    proc.stdout.on('data', (rawChunk: Buffer) => {
      let chunk = rawChunk;
      if (leftoverByte !== null) {
        chunk = Buffer.concat([Buffer.from([leftoverByte]), rawChunk]);
        leftoverByte = null;
      }
      if (chunk.length % 2 !== 0) {
        leftoverByte = chunk[chunk.length - 1];
        chunk = chunk.subarray(0, chunk.length - 1);
      }
      if (chunk.length === 0) return;

      const count = chunk.length / 2;
      const b1 = Buffer.allocUnsafe(chunk.length);
      const b2 = Buffer.allocUnsafe(chunk.length);

      for (let i = 0; i < count; i++) {
        const x = chunk.readInt16LE(i * 2) / 32768;
        const t = sampleIdx / OUTPUT_SR;

        // Advance monotonically through pre-planned raised-cosine transition ramps (zero lag, zero drift)
        while (rampIdx < ramps.length && t >= ramps[rampIdx].endSec) {
          curW1 = ramps[rampIdx].toW1;
          curOv = ramps[rampIdx].toOv;
          rampIdx++;
        }
        let w1 = curW1;
        let ov = curOv;
        if (rampIdx < ramps.length && t > ramps[rampIdx].startSec) {
          const r = ramps[rampIdx];
          const u = (t - r.startSec) / Math.max(1e-6, r.endSec - r.startSec);
          const s = 0.5 - 0.5 * Math.cos(Math.PI * u);
          w1 = r.fromW1 + (r.toW1 - r.fromW1) * s;
          ov = r.fromOv + (r.toOv - r.fromOv) * s;
        }

        // Flat-loudness blended equal-power crossfade (eliminates -3 dB center dip at ±92% pan)
        const theta = (1 - w1) * halfPi;
        const g1 = 0.54 * Math.cos(theta) + 0.46 * w1;
        const g2 = 0.54 * Math.sin(theta) + 0.46 * (1 - w1);

        let y1: number;
        let y2: number;

        if (params.centerBlendOverlaps) {
          y1 = x * g1;
          y2 = x * g2;
        } else {
          // Keep complementary crossover filter warm for click-free entry into overlap cues
          lp1 += lpAlpha * (x - lp1);
          lp2 += lpAlpha * (lp1 - lp2);
          if (ov <= 0.002) {
            y1 = x * g1;
            y2 = x * g2;
          } else {
            const lowPart = lp2;
            const highPart = x - lp2;
            const turnY1 = x * g1;
            const turnY2 = x * g2;
            y1 = turnY1 * (1 - ov) + lowPart * ov;
            y2 = turnY2 * (1 - ov) + highPart * ov;
          }
        }

        const c1 = Math.max(-1, Math.min(1, y1));
        const c2 = Math.max(-1, Math.min(1, y2));
        b1.writeInt16LE(Math.round(c1 * 32767), i * 2);
        b2.writeInt16LE(Math.round(c2 * 32767), i * 2);

        v1SumSq += c1 * c1;
        v2SumSq += c2 * c2;
        const bin = Math.min(bins - 1, Math.floor((sampleIdx / estTotalSamples) * bins));
        const a1 = Math.abs(c1);
        const a2 = Math.abs(c2);
        if (a1 > v1Peaks[bin]) v1Peaks[bin] = Number(a1.toFixed(4));
        if (a2 > v2Peaks[bin]) v2Peaks[bin] = Number(a2.toFixed(4));

        sampleIdx++;
      }

      dataBytes += chunk.length;
      out1.write(b1);
      out2.write(b2);
    });

    proc.stderr.on('data', (d: Buffer) => {
      errText += d.toString();
    });

    proc.on('close', (code) => {
      out1.end();
      out2.end();
      if (code === 0) resolve();
      else reject(new Error(`Vocal split export failed: ${errText.slice(-240)}`));
    });
    proc.on('error', reject);
  });

  await Promise.all([
    new Promise<void>((res, rej) => {
      if (out1.writableFinished) res();
      else {
        out1.once('finish', res);
        out1.once('error', rej);
      }
    }),
    new Promise<void>((res, rej) => {
      if (out2.writableFinished) res();
      else {
        out2.once('finish', res);
        out2.once('error', rej);
      }
    }),
  ]);

  const finalHeader = createWavHeader(dataBytes, OUTPUT_SR, 1);
  for (const p of [params.v1WavPath, params.v2WavPath]) {
    const fd = fs.openSync(p, 'r+');
    try {
      fs.writeSync(fd, finalHeader, 0, 44, 0);
    } finally {
      fs.closeSync(fd);
    }
  }

  const totalFrames = Math.max(1, sampleIdx);
  const rms1 = Math.sqrt(v1SumSq / totalFrames);
  const rms2 = Math.sqrt(v2SumSq / totalFrames);
  const v1RmsDb = rms1 <= 1e-5 ? -80 : Number(Math.max(-80, 20 * Math.log10(rms1)).toFixed(2));
  const v2RmsDb = rms2 <= 1e-5 ? -80 : Number(Math.max(-80, 20 * Math.log10(rms2)).toFixed(2));

  return { v1RmsDb, v2RmsDb, v1Peaks, v2Peaks };
}

function buildDuetStemChannel(params: {
  id: 'vocalist_1' | 'vocalist_2';
  safeFileId: string;
  rmsDb: number;
  sourceRmsDb: number;
  peaks: number[];
  confidence: number;
  detectedType: 'solo' | 'duet';
  sharePct: number;
  pitchHz: number;
  centerBlendOverlaps: boolean;
  cacheBust?: number;
}): StemChannel {
  const defaults = BOLLYWOOD_DEFAULT_ROUTING[params.id];
  const diff = params.rmsDb - params.sourceRmsDb;
  const energyActive = diff > -34;
  const stemConfidence =
    params.detectedType === 'duet'
      ? Math.max(25, Math.min(88, Math.round(params.confidence)))
      : Math.max(18, Math.min(54, Math.round(params.confidence * 0.65)));

  const roleLabel = params.id === 'vocalist_1' ? 'Lower-register voice' : 'Higher-register voice';
  const note =
    params.detectedType === 'duet'
      ? `${roleLabel} (~${Math.round(params.pitchHz)} Hz, ${params.sharePct}% of vocal time). ${
          params.centerBlendOverlaps
            ? 'Overlapping lines are blended to center.'
            : 'Overlapping lines use complementary spectral split.'
        }`
      : `Manual duet split — detector classified this track as mostly solo. Verify panning or switch back to Solo.`;

  const suffix = params.cacheBust ? `?v=${VOCAL_SPLIT_VERSION}_${params.cacheBust}` : '';
  return {
    id: params.id,
    name: defaults.name,
    role: 'vocal',
    confidence: stemConfidence,
    detected: energyActive && params.sharePct >= 8,
    confidenceNote: note,
    audioUrl: `/api/stems/${params.safeFileId}/${params.id}${suffix}`,
    waveformPeaks: params.peaks,
    pan: defaults.pan,
    volume: 112,
    gainDb: 0,
    stereoWidth: defaults.width,
    eqLowDb: 0,
    eqMidDb: 0,
    eqHighDb: 0,
    reverb: 6,
    delayMs: 0,
    noiseReduction: 0,
    enhancement: 18,
    mute: false,
    solo: false,
    phaseInvert: false,
  };
}

function buildTimelineFromSegments(
  segments: VocalCueSegment[],
  durationSec: number,
  bins = TIMELINE_BINS
): VocalTimelineBin[] {
  const out: VocalTimelineBin[] = new Array(bins).fill('none');
  if (segments.length === 0 || durationSec <= 0) return out;
  const binDur = durationSec / bins;

  for (let b = 0; b < bins; b++) {
    const bStart = b * binDur;
    const bEnd = (b + 1) * binDur;
    let dV1 = 0;
    let dV2 = 0;
    let dBoth = 0;
    for (const seg of segments) {
      if (seg.endSec <= bStart || seg.startSec >= bEnd) continue;
      const ov = Math.min(bEnd, seg.endSec) - Math.max(bStart, seg.startSec);
      if (seg.role === 'v1') dV1 += ov;
      else if (seg.role === 'v2') dV2 += ov;
      else if (seg.role === 'both') dBoth += ov;
    }
    const vTot = dV1 + dV2 + dBoth;
    if (vTot < binDur * 0.3) {
      out[b] = 'none';
    } else if (dBoth >= binDur * 0.28 || (dBoth >= dV1 && dBoth >= dV2 && dBoth > 0)) {
      out[b] = 'both';
    } else if (dV1 >= dV2) {
      out[b] = 'v1';
    } else {
      out[b] = 'v2';
    }
  }
  return out;
}

function computeSharesFromSegments(segments: VocalCueSegment[]): {
  vocalist1SharePct: number;
  vocalist2SharePct: number;
  overlapPct: number;
} {
  let dV1 = 0;
  let dV2 = 0;
  let dBoth = 0;
  for (const seg of segments) {
    if (seg.role === 'v1') dV1 += seg.durationSec;
    else if (seg.role === 'v2') dV2 += seg.durationSec;
    else if (seg.role === 'both') dBoth += seg.durationSec;
  }
  const total = dV1 + dV2 + dBoth;
  if (total <= 1e-4) {
    return { vocalist1SharePct: 0, vocalist2SharePct: 0, overlapPct: 0 };
  }
  const vocalist1SharePct = Math.round((dV1 / total) * 100);
  const vocalist2SharePct = Math.round((dV2 / total) * 100);
  const overlapPct = Math.max(0, 100 - vocalist1SharePct - vocalist2SharePct);
  return { vocalist1SharePct, vocalist2SharePct, overlapPct };
}

function formatDetectionNote(plan: SongRoutingPlan, overlapPct: number, centerBlend: boolean): string {
  const vocalCueCount = plan.vocalSegments.filter((s) => s.role !== 'instrumental').length;
  if (vocalCueCount === 0) {
    return 'Limited clear pitched vocal segments detected — keeping vocals safely centered in both channels.';
  }
  if (plan.detectedType === 'duet') {
    const overlapMode = centerBlend
      ? 'overlapping lines blend to center.'
      : 'overlapping lines use a complementary low/high spectral split.';
    return `Pre-scanned full track (${plan.durationSec.toFixed(1)}s) into ${vocalCueCount} locked vocal cues (~${plan.vocalist1Hz} Hz & ~${plan.vocalist2Hz} Hz, ${plan.pitchGapSemitones.toFixed(1)} st apart, ~${overlapPct}% overlap) with ${plan.plannedTransitions} valley-aligned transitions (${plan.suppressedFlickers} brief flips smoothed); ${overlapMode}`;
  }
  return `Pre-scanned full track (${plan.durationSec.toFixed(1)}s): single continuous vocal register detected (${plan.pitchGapSemitones.toFixed(1)} semitone span across ${vocalCueCount} vocal ${vocalCueCount === 1 ? 'cue' : 'cues'}). Keeping vocals locked smoothly to center in both channels; switch to Duet to force a split.`;
}

async function scanIsolatedVocalPlan(vocalsWavPath: string): Promise<SongPlanBuildResult> {
  const samples = await decodeMonoFloat32(vocalsWavPath, ANALYSIS_SR);
  const numFrames = Math.max(1, Math.floor(Math.max(0, samples.length - FFT_SIZE) / HOP_SAMPLES) + 1);
  const durationSec = samples.length / ANALYSIS_SR;

  const rmsBandArr = new Float32Array(numFrames);
  const flatnessArr = new Float32Array(numFrames);
  const f0RawArr = new Float32Array(numFrames);
  const salienceArr = new Float32Array(numFrames);
  const secondF0Arr = new Float32Array(numFrames);
  const secondSalArr = new Float32Array(numFrames);
  const harmRatioArr = new Float32Array(numFrames);
  const centroidArr = new Float32Array(numFrames);
  const brightArr = new Float32Array(numFrames);

  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const mag = new Float32Array(NUM_BINS);
  const bandCount = BAND_HI - BAND_LO + 1;
  const brightSplitBin = Math.floor(1200 / BIN_HZ);
  const hrMinBin = Math.floor(135 / BIN_HZ);
  const hrMaxBin = Math.ceil(3600 / BIN_HZ);

  for (let f = 0; f < numFrames; f++) {
    const offset = f * HOP_SAMPLES;
    const len = Math.min(FFT_SIZE, samples.length - offset);
    if (len < 256) {
      flatnessArr[f] = 1;
      continue;
    }

    let sumSqTime = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = i < len ? samples[offset + i] : 0;
      sumSqTime += s * s;
      re[i] = s * HANN_WIN[i];
      im[i] = 0;
    }
    const rmsTime = Math.sqrt(sumSqTime / len);

    fft2048(re, im);
    let bandSq = 0;
    let hiSq = 0;
    let logSum = 0;
    let centNum = 0;
    let centDen = 0;
    for (let b = 0; b < NUM_BINS; b++) {
      const m = Math.sqrt(re[b] * re[b] + im[b] * im[b]);
      mag[b] = m;
      if (b >= BAND_LO && b <= BAND_HI) {
        const m2 = m * m;
        bandSq += m2;
        if (b >= brightSplitBin) hiSq += m2;
        logSum += Math.log(m + 1e-6);
        centNum += b * BIN_HZ * m;
        centDen += m;
      }
    }
    const rmsBand = Math.sqrt(bandSq / bandCount);
    rmsBandArr[f] = rmsTime > 0.002 ? rmsBand : 0;
    flatnessArr[f] = rmsBand > 1e-5 ? Math.exp(logSum / bandCount) / rmsBand : 1;
    centroidArr[f] = centDen > 1e-6 ? centNum / centDen : 0;
    brightArr[f] = bandSq > 1e-9 ? Math.sqrt(hiSq / bandSq) : 0;

    if (rmsTime > 0.0025 && rmsBand > 1e-3) {
      const hss = computeHssFrame(mag, rmsBand);
      f0RawArr[f] = hss.f0Hz;
      salienceArr[f] = hss.salience;
      secondF0Arr[f] = hss.secondF0Hz;
      secondSalArr[f] = hss.secondSalience;

      if (hss.f0Hz > 0) {
        const useSec = hss.secondF0Hz > 0 && hss.secondSalience >= hss.salience * 0.42 && hss.secondSalience >= 0.95;
        let harmE = 0;
        let totE = 1e-9;
        for (let b = hrMinBin; b <= hrMaxBin; b++) {
          const m2 = mag[b] * mag[b];
          totE += m2;
          const hz = b * BIN_HZ;
          const k1 = Math.max(1, Math.round(hz / hss.f0Hz));
          let onHarm = Math.abs(hz - k1 * hss.f0Hz) <= Math.max(20, 0.025 * k1 * hss.f0Hz);
          if (!onHarm && useSec) {
            const k2 = Math.max(1, Math.round(hz / hss.secondF0Hz));
            onHarm = Math.abs(hz - k2 * hss.secondF0Hz) <= Math.max(20, 0.025 * k2 * hss.secondF0Hz);
          }
          if (onHarm) harmE += m2;
        }
        harmRatioArr[f] = harmE / totE;
      }
    }
    if ((f & 63) === 63) {
      await new Promise<void>((r) => setImmediate(r));
    }
  }

  return buildSongRoutingPlan({
    totalFrames: numFrames,
    hopSec: HOP_SEC,
    durationSec,
    rmsBand: rmsBandArr,
    flatness: flatnessArr,
    f0Raw: f0RawArr,
    salience: salienceArr,
    secondF0: secondF0Arr,
    secondSalience: secondSalArr,
    harmRatio: harmRatioArr,
    centroidHz: centroidArr,
    brightRatio: brightArr,
    mode: 'isolated_vocal',
  });
}

export async function analyzeAndSplitVocals(params: {
  vocalsWavPath: string;
  trackStemsDir: string;
  fileId: string;
  sourceRmsDb: number;
  centerBlendOverlaps?: boolean;
  forceRegenerate?: boolean;
  precomputedPlan?: SongPlanBuildResult;
  rescanAudio?: boolean;
}): Promise<{
  analysis: VocalRoutingAnalysis;
  duetStems: StemChannel[];
}> {
  const safeId = assertSafeId(params.fileId);
  const centerBlend = params.centerBlendOverlaps !== false;
  const cachePath = resolveInside(params.trackStemsDir, 'vocal_routing_meta.json');
  const planPath = resolveInside(params.trackStemsDir, 'song_plan.json');
  const v1WavPath = resolveInside(params.trackStemsDir, 'vocalist_1.wav');
  const v2WavPath = resolveInside(params.trackStemsDir, 'vocalist_2.wav');
  const v1Mp3Path = resolveInside(params.trackStemsDir, 'vocalist_1.mp3');
  const v2Mp3Path = resolveInside(params.trackStemsDir, 'vocalist_2.mp3');

  if (
    !params.forceRegenerate &&
    !params.rescanAudio &&
    !params.precomputedPlan &&
    fs.existsSync(cachePath) &&
    fs.existsSync(v1WavPath) &&
    fs.existsSync(v2WavPath) &&
    fs.existsSync(v1Mp3Path) &&
    fs.existsSync(v2Mp3Path)
  ) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as VocalSplitCache;
      if (
        cached.version === VOCAL_SPLIT_VERSION &&
        cached.centerBlendOverlaps === centerBlend &&
        cached.analysis?.songPlan?.version === SONG_PLAN_VERSION &&
        Array.isArray(cached.duetStems) &&
        cached.duetStems.length === 2
      ) {
        return { analysis: cached.analysis, duetStems: cached.duetStems };
      }
    } catch {
      // regenerate cleanly
    }
  }

  let plan: SongRoutingPlan | null = null;
  if (params.precomputedPlan) {
    plan = params.precomputedPlan.plan;
  } else if (!params.rescanAudio && fs.existsSync(planPath)) {
    try {
      const stored = JSON.parse(fs.readFileSync(planPath, 'utf8')) as SongRoutingPlan;
      if (
        stored &&
        stored.version === SONG_PLAN_VERSION &&
        Array.isArray(stored.vocalSegments) &&
        stored.vocalSegments.length > 0
      ) {
        plan = stored;
      }
    } catch {
      plan = null;
    }
  }

  if (!plan) {
    const scanned = await scanIsolatedVocalPlan(params.vocalsWavPath);
    plan = scanned.plan;
  }

  // Persist the locked song routing plan so toggling overlap mode is near-instant
  fs.writeFileSync(planPath, JSON.stringify(plan));

  const { detectedType, confidence, vocalist1Hz: c1Freq, vocalist2Hz: c2Freq, pitchGapSemitones } = plan;
  const crossoverHz = Math.max(220, Math.min(720, Math.sqrt(Math.max(80, c1Freq) * Math.max(80, c2Freq)) * 1.25));
  const timeline = buildTimelineFromSegments(plan.vocalSegments, plan.durationSec, TIMELINE_BINS);
  const { vocalist1SharePct, vocalist2SharePct, overlapPct } = computeSharesFromSegments(plan.vocalSegments);
  const detectionNote = formatDetectionNote(plan, overlapPct, centerBlend);

  const envelope = compileVocalEnvelope(
    plan.vocalSegments,
    centerBlend,
    plan.crossfadeMs,
    plan.durationSec
  );

  const splitStats = await writeSplitVocalWavs({
    vocalsWavPath: params.vocalsWavPath,
    v1WavPath,
    v2WavPath,
    envelope,
    durationSec: plan.durationSec,
    centerBlendOverlaps: centerBlend,
    crossoverHz,
  });

  await Promise.all([
    execFileAsync(
      'ffmpeg',
      ['-y', '-v', 'error', '-threads', '1', '-i', v1WavPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', '-compression_level', '7', '-id3v2_version', '3', v1Mp3Path],
      { timeout: 120000 }
    ),
    execFileAsync(
      'ffmpeg',
      ['-y', '-v', 'error', '-threads', '1', '-i', v2WavPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', '-compression_level', '7', '-id3v2_version', '3', v2Mp3Path],
      { timeout: 120000 }
    ),
  ]);

  const cacheBust = Date.now();
  const duetStems: StemChannel[] = [
    buildDuetStemChannel({
      id: 'vocalist_1',
      safeFileId: safeId,
      rmsDb: splitStats.v1RmsDb,
      sourceRmsDb: params.sourceRmsDb,
      peaks: splitStats.v1Peaks,
      confidence,
      detectedType,
      sharePct: vocalist1SharePct,
      pitchHz: c1Freq,
      centerBlendOverlaps: centerBlend,
      cacheBust,
    }),
    buildDuetStemChannel({
      id: 'vocalist_2',
      safeFileId: safeId,
      rmsDb: splitStats.v2RmsDb,
      sourceRmsDb: params.sourceRmsDb,
      peaks: splitStats.v2Peaks,
      confidence,
      detectedType,
      sharePct: vocalist2SharePct,
      pitchHz: c2Freq,
      centerBlendOverlaps: centerBlend,
      cacheBust,
    }),
  ];

  const analysis: VocalRoutingAnalysis = {
    detectedType,
    confidence,
    detectionNote,
    method: 'Full-Song Pre-Planned Cues · HSS + Viterbi (Local DSP)',
    vocalist1Hz: Math.round(c1Freq),
    vocalist2Hz: Math.round(c2Freq),
    pitchGapSemitones: Number(pitchGapSemitones.toFixed(1)),
    vocalist1SharePct,
    vocalist2SharePct,
    overlapPct,
    centerBlendApplied: centerBlend,
    timeline,
    songPlan: plan,
  };

  const cachePayload: VocalSplitCache = {
    analysis,
    duetStems,
    centerBlendOverlaps: centerBlend,
    version: VOCAL_SPLIT_VERSION,
  };
  fs.writeFileSync(cachePath, JSON.stringify(cachePayload));

  return { analysis, duetStems };
}
