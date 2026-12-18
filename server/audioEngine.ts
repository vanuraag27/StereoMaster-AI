import { execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type {
  AudioAnalysis,
  ConversionMode,
  ExportConfig,
  OutputFormat,
  ProcessingProfile,
  SampleTrackInfo,
} from '../src/types/audio.ts';
import { DEFAULT_PROFILE, EQ_FREQUENCIES, MODE_DESCRIPTIONS } from '../src/types/audio.ts';

const execFileAsync = promisify(execFile);

export const WORKSPACE_ROOT = process.cwd();
export const UPLOADS_DIR = path.resolve(WORKSPACE_ROOT, 'data', 'uploads');
export const EXPORTS_DIR = path.resolve(WORKSPACE_ROOT, 'data', 'exports');
export const PREVIEWS_DIR = path.resolve(WORKSPACE_ROOT, 'data', 'previews');
export const SAMPLES_DIR = path.resolve(WORKSPACE_ROOT, 'samples');

for (const dir of [UPLOADS_DIR, EXPORTS_DIR, PREVIEWS_DIR, SAMPLES_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

export function assertSafeId(id: string): string {
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(id)) {
    throw new Error('Invalid resource identifier');
  }
  return id;
}

export function resolveInside(baseDir: string, fileName: string): string {
  const safeName = path.basename(fileName);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  return resolved;
}

export const SAMPLE_CATALOG: SampleTrackInfo[] = [
  {
    id: 'sample_spoken_podcast',
    title: 'Spoken Voice & Studio Interview',
    category: 'Spoken Voice / Podcast',
    description: 'Mono close-mic speech with 60Hz mains hum and room hiss.',
    fileName: 'sample_spoken_podcast_mono.wav',
    durationHint: '10s',
  },
  {
    id: 'sample_vintage_bollywood',
    title: 'Vintage Mono Vocal & Tanpura',
    category: 'Old Bollywood / Heritage',
    description: 'Warm mono vocal-formant melody with drone harmonics and tape crackle.',
    fileName: 'sample_vintage_bollywood_mono.wav',
    durationHint: '12s',
  },
  {
    id: 'sample_classical_strings',
    title: 'Classical String Quartet',
    category: 'Classical / Acoustic',
    description: 'Rich mono harmonic string progression ideal for natural spatial depth.',
    fileName: 'sample_classical_strings_mono.wav',
    durationHint: '12s',
  },
  {
    id: 'sample_acoustic_percussion',
    title: 'Acoustic Guitar & Percussion Groove',
    category: 'Music Production',
    description: 'Mono rhythmic strums and crisp percussive transients.',
    fileName: 'sample_acoustic_percussion_mono.wav',
    durationHint: '10s',
  },
  {
    id: 'sample_noisy_lowbitrate',
    title: 'Noisy Low-Bitrate Recording',
    category: 'Restoration Test (MP3)',
    description: 'Compressed mono MP3 with broadband hiss and near-0dB peaks.',
    fileName: 'sample_noisy_lowbitrate_mono.mp3',
    durationHint: '10s',
  },
  {
    id: 'sample_bollywood_ensemble',
    title: 'Bollywood Multi-Instrument Mono Mix',
    category: 'Vocal · Tabla · Bass · Guitar · Flute',
    description: 'Layered mono vocal, tabla percussion, bass, plucked guitar, and flute harmonics.',
    fileName: 'sample_bollywood_ensemble_mono.wav',
    durationHint: '12s',
  },
];

let sampleInitPromise: Promise<void> | null = null;

export async function ensureSampleFiles(): Promise<void> {
  if (sampleInitPromise) return sampleInitPromise;
  sampleInitPromise = (async () => {
    const generators: Array<{ fileName: string; args: string[] }> = [
      {
        fileName: 'sample_spoken_podcast_mono.wav',
        args: [
          '-y',
          '-f', 'lavfi',
          '-i',
          "aevalsrc='0.32*sin(2*PI*145*t)*(0.5+0.5*sin(2*PI*3.2*t))*sin(2*PI*1.1*t)+0.16*sin(2*PI*435*t)*(0.5+0.5*sin(2*PI*4.1*t))+0.09*sin(2*PI*1250*t)*max(0,sin(2*PI*2.4*t))+0.045*sin(2*PI*60*t)+0.025*(random(0)-0.5)':s=44100:d=10",
          '-ac', '1',
          '-c:a', 'pcm_s16le',
          resolveInside(SAMPLES_DIR, 'sample_spoken_podcast_mono.wav'),
        ],
      },
      {
        fileName: 'sample_vintage_bollywood_mono.wav',
        args: [
          '-y',
          '-f', 'lavfi',
          '-i',
          "aevalsrc='0.22*sin(2*PI*130.81*t)+0.14*sin(2*PI*196.0*t)+0.28*sin(2*PI*(261.63+24*sin(2*PI*0.35*t)+5*sin(2*PI*5.2*t))*t)*(0.6+0.4*sin(2*PI*1.5*t))+0.11*sin(2*PI*523.25*t)*exp(-2.5*mod(t,1.2))+0.03*sin(2*PI*50*t)+0.02*(random(1)-0.5)':s=44100:d=12",
          '-af', 'lowpass=f=7200,highpass=f=90',
          '-ac', '1',
          '-c:a', 'pcm_s16le',
          resolveInside(SAMPLES_DIR, 'sample_vintage_bollywood_mono.wav'),
        ],
      },
      {
        fileName: 'sample_classical_strings_mono.wav',
        args: [
          '-y',
          '-f', 'lavfi',
          '-i',
          "aevalsrc='0.22*sin(2*PI*(196+2.2*sin(2*PI*5.1*t))*t)+0.18*sin(2*PI*(246.94+2.4*sin(2*PI*4.8*t))*t)+0.18*sin(2*PI*(293.66+2.8*sin(2*PI*5.4*t))*t)+0.14*sin(2*PI*(392+3.1*sin(2*PI*5.0*t))*t)+0.08*sin(2*PI*587.33*t)*(0.5+0.5*sin(2*PI*0.4*t))':s=48000:d=12",
          '-af', 'afade=t=in:st=0:d=0.6,afade=t=out:st=11.2:d=0.8',
          '-ac', '1',
          '-c:a', 'pcm_s24le',
          resolveInside(SAMPLES_DIR, 'sample_classical_strings_mono.wav'),
        ],
      },
      {
        fileName: 'sample_acoustic_percussion_mono.wav',
        args: [
          '-y',
          '-f', 'lavfi',
          '-i',
          "aevalsrc='0.35*sin(2*PI*82.41*t)*exp(-4.0*mod(t,0.5))+0.22*sin(2*PI*164.81*t)*exp(-5.0*mod(t,0.5))+0.18*sin(2*PI*329.63*t)*exp(-6.0*mod(t+0.25,0.5))+0.28*(random(2)-0.5)*exp(-38.0*mod(t,0.25))':s=44100:d=10",
          '-ac', '1',
          '-c:a', 'pcm_s16le',
          resolveInside(SAMPLES_DIR, 'sample_acoustic_percussion_mono.wav'),
        ],
      },
      {
        fileName: 'sample_noisy_lowbitrate_mono.mp3',
        args: [
          '-y',
          '-f', 'lavfi',
          '-i',
          "aevalsrc='0.45*sin(2*PI*220*t)*(0.5+0.5*sin(2*PI*2.2*t))+0.35*sin(2*PI*440*t)*exp(-3*mod(t,0.75))+0.14*(random(3)-0.5)+0.08*sin(2*PI*50*t)':s=44100:d=10",
          '-ac', '1',
          '-c:a', 'libmp3lame',
          '-b:a', '96k',
          resolveInside(SAMPLES_DIR, 'sample_noisy_lowbitrate_mono.mp3'),
        ],
      },
      {
        fileName: 'sample_bollywood_ensemble_mono.wav',
        args: [
          '-y',
          '-f', 'lavfi',
          '-i',
          "aevalsrc='0.20*sin(2*PI*73.42*t)+0.24*sin(2*PI*(293.66+12*sin(2*PI*0.4*t)+4*sin(2*PI*5.5*t))*t)*(0.55+0.45*sin(2*PI*1.3*t))+0.18*sin(2*PI*145*t)*exp(-9.0*mod(t,0.5))+0.12*sin(2*PI*987.77*t)*(0.5+0.5*sin(2*PI*0.8*t))+0.14*sin(2*PI*440*t)*exp(-4.5*mod(t+0.25,0.5))+0.08*(random(4)-0.5)*exp(-45.0*mod(t,0.25))':s=44100:d=12",
          '-ac', '1',
          '-c:a', 'pcm_s24le',
          resolveInside(SAMPLES_DIR, 'sample_bollywood_ensemble_mono.wav'),
        ],
      },
    ];

    for (const item of generators) {
      const target = resolveInside(SAMPLES_DIR, item.fileName);
      if (!fs.existsSync(target)) {
        try {
          await execFileAsync('ffmpeg', item.args, { timeout: 25000 });
        } catch (err) {
          console.error(`Failed generating sample ${item.fileName}:`, err);
        }
      }
    }
  })();
  return sampleInitPromise;
}

export async function ensurePreviewAudio(inputPath: string, fileId: string): Promise<string> {
  const safeId = assertSafeId(fileId);
  const mp3Preview = resolveInside(PREVIEWS_DIR, `${safeId}.mp3`);
  const wavPreview = resolveInside(PREVIEWS_DIR, `${safeId}.wav`);

  if (fs.existsSync(mp3Preview)) return mp3Preview;
  if (fs.existsSync(wavPreview) && fs.statSync(wavPreview).size <= 16 * 1024 * 1024) {
    return wavPreview;
  }

  const ext = path.extname(inputPath).toLowerCase();
  const stat = fs.statSync(inputPath);

  // Small WAVs (e.g. sample files) can stay crisp WAV; everything else becomes compact MP3 for fast browser preview
  if (ext === '.wav' && stat.size <= 12 * 1024 * 1024) {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', inputPath, '-vn', '-c:a', 'pcm_s16le', '-ar', '44100', wavPreview],
      { timeout: 60000 }
    );
    return wavPreview;
  }

  // If already MP3 under 18 MB, stream-copy audio without re-encoding (strips album art if any)
  if (ext === '.mp3' && stat.size <= 18 * 1024 * 1024) {
    try {
      await execFileAsync(
        'ffmpeg',
        ['-y', '-i', inputPath, '-vn', '-c:a', 'copy', mp3Preview],
        { timeout: 30000 }
      );
      return mp3Preview;
    } catch {
      // Fall through to re-encode if stream copy fails
    }
  }

  // Re-encode to compact 160 kbps MP3 (or 96 kbps for very large files) so previews stay well under proxy caps
  const bitrate = stat.size > 40 * 1024 * 1024 ? '96k' : '160k';
  await execFileAsync(
    'ffmpeg',
    ['-y', '-i', inputPath, '-vn', '-c:a', 'libmp3lame', '-b:a', bitrate, '-ar', '44100', mp3Preview],
    { timeout: 90000 }
  );
  return mp3Preview;
}

function parseFloatMatch(text: string, regex: RegExp, fallback: number): number {
  const match = text.match(regex);
  if (!match) return fallback;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) ? parsed : fallback;
}

async function extractWaveformAndNoiseFloor(
  inputPath: string,
  channels: number,
  bins = 280
): Promise<{ left: number[]; right: number[]; estimatedNoiseFloorDb: number }> {
  return new Promise((resolve) => {
    const outChannels = channels >= 2 ? 2 : 1;
    const ffmpegProc = spawn(
      'ffmpeg',
      [
        '-v', 'error',
        '-i', inputPath,
        '-vn',
        '-ac', String(outChannels),
        '-ar', '8000',
        '-f', 'f32le',
        'pipe:1',
      ],
      { shell: false }
    );

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const MAX_BYTES = 16 * 1024 * 1024;

    ffmpegProc.stdout.on('data', (chunk: Buffer) => {
      if (totalBytes < MAX_BYTES) {
        chunks.push(chunk);
        totalBytes += chunk.length;
      }
    });

    ffmpegProc.on('close', () => {
      if (totalBytes < 8) {
        resolve({
          left: new Array(bins).fill(0.05),
          right: new Array(bins).fill(0.05),
          estimatedNoiseFloorDb: -60.0,
        });
        return;
      }
      const buf = Buffer.concat(chunks);
      const totalFloats = Math.floor(buf.length / 4);
      const totalFrames = Math.floor(totalFloats / outChannels);
      const step = Math.max(1, Math.floor(totalFrames / bins));
      const left: number[] = [];
      const right: number[] = [];

      // Compute 50ms window RMS values to estimate true noise floor (5th percentile)
      const windowFrames = 400; // 50ms at 8000Hz
      const windowRmsDbs: number[] = [];
      for (let start = 0; start + windowFrames <= totalFrames; start += windowFrames) {
        let sumSq = 0;
        for (let f = start; f < start + windowFrames; f++) {
          const offset = f * outChannels * 4;
          const val = buf.readFloatLE(offset);
          sumSq += val * val;
        }
        const rms = Math.sqrt(sumSq / windowFrames);
        const db = rms <= 1e-5 ? -90 : Math.max(-90, 20 * Math.log10(rms));
        windowRmsDbs.push(db);
      }
      windowRmsDbs.sort((a, b) => a - b);
      const p5Index = Math.min(
        windowRmsDbs.length - 1,
        Math.max(0, Math.floor(windowRmsDbs.length * 0.05))
      );
      const estimatedNoiseFloorDb =
        windowRmsDbs.length > 0 ? Number(windowRmsDbs[p5Index].toFixed(2)) : -60.0;

      for (let b = 0; b < bins; b++) {
        const startFrame = b * step;
        const endFrame = Math.min(totalFrames, (b + 1) * step);
        let maxL = 0;
        let maxR = 0;
        for (let f = startFrame; f < endFrame; f++) {
          const offset = f * outChannels * 4;
          if (offset + 4 <= buf.length) {
            const valL = Math.abs(buf.readFloatLE(offset));
            if (valL > maxL) maxL = valL;
            if (outChannels === 2 && offset + 8 <= buf.length) {
              const valR = Math.abs(buf.readFloatLE(offset + 4));
              if (valR > maxR) maxR = valR;
            } else {
              maxR = maxL;
            }
          }
        }
        left.push(Math.min(1, Number(maxL.toFixed(4))));
        right.push(Math.min(1, Number(maxR.toFixed(4))));
      }
      resolve({ left, right, estimatedNoiseFloorDb });
    });

    ffmpegProc.on('error', () => {
      resolve({
        left: new Array(bins).fill(0.05),
        right: new Array(bins).fill(0.05),
        estimatedNoiseFloorDb: -60.0,
      });
    });
  });
}

function buildRecommendedProfile(params: {
  channels: number;
  channelClassification: AudioAnalysis['channelClassification'];
  noiseFloorDb: number;
  integratedLufs: number;
  clippingDetected: boolean;
  fileName: string;
}): {
  mode: ConversionMode;
  reason: string;
  profile: ProcessingProfile;
} {
  const lowerName = params.fileName.toLowerCase();
  const isVoice = /voice|speech|podcast|interview|talk|spoken|lecture/.test(lowerName);
  const isClassical = /classical|string|orchestra|symphony|violin|cello|piano/.test(lowerName);
  const isVintage = /vintage|bollywood|hindi|old|retro|vinyl|tape/.test(lowerName);

  let mode: ConversionMode = 'ai_intelligent';
  let reason =
    'AI Intelligent Stereo recommended to anchor centered vocals/melody while spatially separating harmonic accompaniment.';

  if (isVoice) {
    mode = 'natural';
    reason =
      'Natural Stereo recommended for spoken voice so speech remains centered, phase-coherent, and free of artificial reverb.';
  } else if (isClassical) {
    mode = 'cinematic';
    reason =
      'Cinematic Stereo recommended for acoustic/classical material to create natural concert hall depth without vocal smear.';
  } else if (isVintage) {
    mode = 'ai_intelligent';
    reason =
      'AI Intelligent Stereo + Vintage Restoration recommended to isolate centered heritage vocals while gently expanding accompaniment.';
  }

  const modeDefaults = MODE_DESCRIPTIONS[mode].defaults;
  const noisy = params.noiseFloorDb > -52;
  const noiseReduction = noisy ? Math.min(70, Math.round((params.noiseFloorDb + 62) * 2.2)) : 18;
  const clickPopReduction = isVintage || params.clippingDetected ? 35 : 10;

  const profile: ProcessingProfile = {
    ...DEFAULT_PROFILE,
    ...modeDefaults,
    mode,
    noiseReduction,
    hissHumRemoval: noisy || isVoice || isVintage,
    clickPopReduction,
    lowFreqCleanup: true,
    highFreqClarity: isVintage ? 42 : 28,
    distortionGuard: true,
    outputLoudness: isVoice ? -16 : -14,
    loudnessNormEnabled: true,
  };

  return { mode, reason, profile };
}

export async function analyzeAudioFile(
  inputPath: string,
  fileId: string,
  originalFileName: string,
  fileSize: number,
  isSample = false
): Promise<AudioAnalysis> {
  const { stdout: probeRaw } = await execFileAsync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', inputPath],
    { timeout: 20000 }
  );

  const probe = JSON.parse(probeRaw);
  const audioStream = (probe.streams || []).find((s: { codec_type?: string }) => s.codec_type === 'audio');
  if (!audioStream) {
    throw new Error('No valid audio stream found in the uploaded file.');
  }

  const formatInfo = probe.format || {};
  const duration = Number.parseFloat(audioStream.duration || formatInfo.duration || '0') || 0;
  const sampleRate = Number.parseInt(audioStream.sample_rate || '44100', 10) || 44100;
  const channels = Number.parseInt(audioStream.channels || '1', 10) || 1;
  const channelLayout = audioStream.channel_layout || (channels === 1 ? 'mono' : 'stereo');
  const bitDepthRaw = audioStream.bits_per_raw_sample || audioStream.bits_per_sample;
  const bitDepth = bitDepthRaw && Number(bitDepthRaw) > 0 ? Number(bitDepthRaw) : null;
  const bitrateRaw = audioStream.bit_rate || formatInfo.bit_rate;
  const bitrate = bitrateRaw && Number(bitrateRaw) > 0 ? Math.round(Number(bitrateRaw) / 1000) : null;

  // Analyze EBU R128 loudness & time-domain stats
  let statsStderr = '';
  try {
    const res = await execFileAsync(
      'ffmpeg',
      [
        '-nostats',
        '-i', inputPath,
        '-vn',
        '-af', 'ebur128=peak=true,astats=metadata=0:reset=0',
        '-f', 'null',
        '-',
      ],
      { timeout: 60000, maxBuffer: 10 * 1024 * 1024 }
    );
    statsStderr = res.stderr || '';
  } catch (err: unknown) {
    const execErr = err as { stderr?: string };
    statsStderr = execErr.stderr || '';
  }

  const summarySection = statsStderr.split('Summary:').pop() || statsStderr;
  const peakDb = parseFloatMatch(statsStderr, /Peak level dB:\s*([-+]?\d+(?:\.\d+)?)/, -1.5);
  const rmsDb = parseFloatMatch(statsStderr, /RMS level dB:\s*([-+]?\d+(?:\.\d+)?)/, -18.5);
  const integratedLufs = parseFloatMatch(summarySection, /I:\s*([-+]?\d+(?:\.\d+)?)\s*LUFS/, -18.0);
  const lra = parseFloatMatch(summarySection, /LRA:\s*([-+]?\d+(?:\.\d+)?)\s*LU/, 6.0);
  const truePeakDb = parseFloatMatch(summarySection, /Peak:\s*([-+]?\d+(?:\.\d+)?)\s*dBFS/, peakDb);
  const flatFactor = parseFloatMatch(statsStderr, /Flat factor:\s*([-+]?\d+(?:\.\d+)?)/, 0);
  const clippedSamples = Math.max(0, Math.round(flatFactor * 10));
  const clippingDetected = peakDb >= -0.15 || truePeakDb >= -0.05 || clippedSamples > 5;

  // Determine True Mono vs Dual-Mono vs True Stereo
  let channelClassification: AudioAnalysis['channelClassification'] = 'True Mono';
  let stereoCorrelation = 1.0;

  if (channels >= 2) {
    try {
      const diffRes = await execFileAsync(
        'ffmpeg',
        [
          '-nostats',
          '-i', inputPath,
          '-vn',
          '-af', 'pan=mono|c0=0.5*c0-0.5*c1,astats=metadata=0:reset=0',
          '-f', 'null',
          '-',
        ],
        { timeout: 40000, maxBuffer: 5 * 1024 * 1024 }
      );
      const diffStderr = diffRes.stderr || '';
      const diffRms = parseFloatMatch(diffStderr, /RMS level dB:\s*([-+]?\d+(?:\.\d+)?)/, -120);
      if (diffRms < -65 || diffRms < rmsDb - 22 || diffStderr.includes('-inf')) {
        channelClassification = 'Dual-Mono (Identical L/R)';
        stereoCorrelation = 1.0;
      } else {
        channelClassification = 'Stereo';
        const diffRatio = Math.pow(10, (diffRms - rmsDb) / 20);
        stereoCorrelation = Number(Math.max(-1, Math.min(1, 1 - diffRatio * 1.4)).toFixed(3));
      }
    } catch {
      channelClassification = 'Stereo';
      stereoCorrelation = 0.65;
    }
  }

  const [pcmAnalysis] = await Promise.all([
    extractWaveformAndNoiseFloor(inputPath, channels),
    ensurePreviewAudio(inputPath, fileId),
  ]);
  const waveformPeaks = { left: pcmAnalysis.left, right: pcmAnalysis.right };
  const noiseFloorDb = pcmAnalysis.estimatedNoiseFloorDb;

  const rec = buildRecommendedProfile({
    channels,
    channelClassification,
    noiseFloorDb,
    integratedLufs,
    clippingDetected,
    fileName: originalFileName,
  });

  const ext = path.extname(originalFileName).replace('.', '').toUpperCase();

  return {
    fileId,
    fileName: originalFileName,
    fileSize,
    format: ext || String(formatInfo.format_name || 'AUDIO').toUpperCase(),
    codec: String(audioStream.codec_name || 'unknown').toUpperCase(),
    duration: Number(duration.toFixed(2)),
    sampleRate,
    bitDepth,
    bitrate,
    channels,
    channelLayout,
    channelClassification,
    peakDb: Number(peakDb.toFixed(2)),
    rmsDb: Number(rmsDb.toFixed(2)),
    integratedLufs: Number(integratedLufs.toFixed(2)),
    lra: Number(lra.toFixed(2)),
    truePeakDb: Number(truePeakDb.toFixed(2)),
    noiseFloorDb: Number(noiseFloorDb.toFixed(2)),
    clippingDetected,
    clippedSamples,
    stereoCorrelation,
    recommendedMode: rec.mode,
    recommendedReason: rec.reason,
    recommendedProfile: rec.profile,
    waveformPeaks,
    previewUrl: `/api/audio/${fileId}/preview`,
    isSample,
  };
}

export function buildFfmpegFilterGraph(
  profile: ProcessingProfile,
  sourceChannels: number,
  isDualMono: boolean
): string {
  const filters: string[] = [];

  // 1. Source conditioning: collapse dual-mono to clean mono core before spatial synthesis
  if (sourceChannels === 1 || isDualMono) {
    filters.push(sourceChannels === 1 ? 'pan=mono|c0=c0' : 'pan=mono|c0=0.5*c0+0.5*c1');
  }

  // 2. Restoration Stage
  if (profile.lowFreqCleanup) {
    filters.push('highpass=f=65:poles=2');
  }

  if (profile.hissHumRemoval) {
    const humHz = profile.humFrequency === 60 ? 60 : 50;
    filters.push(`equalizer=f=${humHz}:t=q:w=14:g=-22`);
    filters.push(`equalizer=f=${humHz * 2}:t=q:w=14:g=-14`);
    filters.push('highshelf=f=11500:g=-2.5');
  }

  if (profile.clickPopReduction > 0) {
    const threshold = Math.max(1.5, 6.5 - (profile.clickPopReduction / 100) * 4.5).toFixed(2);
    filters.push(`adeclick=t=${threshold}:w=55:o=75`);
  }

  if (profile.noiseReduction > 0) {
    const nrDb = Math.max(2, Math.round((profile.noiseReduction / 100) * 28));
    filters.push(`afftdn=nr=${nrDb}:nf=-48:tn=1`);
  }

  // 3. Tonal Shaping & 10-Band EQ
  if (profile.bassEnhancement !== 0) {
    filters.push(`bass=g=${profile.bassEnhancement.toFixed(2)}:f=105:w=0.65`);
  }
  if (profile.trebleEnhancement !== 0) {
    filters.push(`treble=g=${profile.trebleEnhancement.toFixed(2)}:f=7500:w=0.65`);
  }
  if (profile.highFreqClarity > 0) {
    const presenceGain = ((profile.highFreqClarity / 100) * 3.8).toFixed(2);
    filters.push(`equalizer=f=3400:t=q:w=1.2:g=${presenceGain}`);
  }

  profile.eqBands.forEach((gain, idx) => {
    if (Math.abs(gain) >= 0.1) {
      const freq = EQ_FREQUENCIES[idx];
      filters.push(`equalizer=f=${freq}:t=q:w=1.41:g=${gain.toFixed(2)}`);
    }
  });

  // 4. Mono-to-Stereo Spatial Engine (Distinct DSP architectures per mode)
  const widthFactor = Math.max(0, Math.min(2.0, profile.stereoWidth / 100));
  const balanceVal = Math.max(-1, Math.min(1, profile.balance / 50));
  const vocalAnchor = Math.max(0, Math.min(1, profile.vocalCenter / 100));

  // Promote to 2 channels for spatial matrix
  filters.push('aformat=channel_layouts=stereo');

  if (profile.mode === 'natural') {
    const sideGain = (0.35 * widthFactor * (1.25 - vocalAnchor * 0.4)).toFixed(3);
    filters.push(`haas=level_in=1:level_out=1:side_gain=${sideGain}:middle_phase=0`);
    filters.push(`stereotools=mlev=1:slev=${(0.65 + widthFactor * 0.45).toFixed(3)}:balance_out=${balanceVal.toFixed(3)}:softclip=1`);
  } else if (profile.mode === 'ai_intelligent') {
    // Spectral decorrelation: keep core centered via middle gain, widen upper harmonic side energy
    const sideGain = (0.55 * widthFactor * (1.15 - vocalAnchor * 0.35)).toFixed(3);
    const delayL = (1.8 + widthFactor * 2.2).toFixed(2);
    const delayR = (2.4 + widthFactor * 3.1).toFixed(2);
    filters.push(`haas=level_in=1:level_out=1:side_gain=${sideGain}:left_delay=${delayL}:right_delay=${delayR}:middle_phase=0`);
    filters.push(`extrastereo=m=${(1.0 + widthFactor * 0.75).toFixed(3)}:c=1`);
    filters.push(`stereotools=mlev=${(0.95 + vocalAnchor * 0.15).toFixed(3)}:slev=${(0.85 * widthFactor).toFixed(3)}:balance_out=${balanceVal.toFixed(3)}:softclip=1`);
  } else if (profile.mode === 'studio_wide') {
    const delayMs = (6.0 + widthFactor * 4.5).toFixed(2);
    filters.push(`stereowiden=delay=${delayMs}:feedback=0.25:crossfeed=0.35:drymix=0.78`);
    filters.push(`stereotools=mlev=1:slev=${(1.15 * widthFactor).toFixed(3)}:balance_out=${balanceVal.toFixed(3)}:softclip=1`);
  } else if (profile.mode === 'cinematic') {
    const sideGain = (0.65 * widthFactor).toFixed(3);
    filters.push(`haas=level_in=1:level_out=1:side_gain=${sideGain}:middle_phase=0`);
    filters.push(`stereotools=mlev=${(0.95 + vocalAnchor * 0.1).toFixed(3)}:slev=${(1.05 * widthFactor).toFixed(3)}:balance_out=${balanceVal.toFixed(3)}:softclip=1`);
  } else {
    // music_production
    const sideGain = (0.52 * widthFactor).toFixed(3);
    filters.push(`haas=level_in=1:level_out=1:side_gain=${sideGain}:middle_phase=0`);
    filters.push(`extrastereo=m=${(1.1 + widthFactor * 0.65).toFixed(3)}:c=1`);
    filters.push(`stereotools=mlev=${(0.95 + vocalAnchor * 0.12).toFixed(3)}:slev=${(0.95 * widthFactor).toFixed(3)}:balance_out=${balanceVal.toFixed(3)}:softclip=1`);
  }

  // 5. Stereo Ambience & Diffused Reverb
  const ambienceMix = (profile.reverb * 0.65 + profile.stereoAmbience * 0.35) / 100;
  if (ambienceMix > 0.04) {
    const d1 = (0.14 * ambienceMix).toFixed(3);
    const d2 = (0.10 * ambienceMix).toFixed(3);
    const d3 = (0.07 * ambienceMix).toFixed(3);
    filters.push(`aecho=0.88:0.82:24|43|67:${d1}|${d2}|${d3}`);
  }

  // 6. Dynamics Compression
  if (profile.compressionIntensity > 0) {
    const ratio = (1.5 + (profile.compressionIntensity / 100) * 3.5).toFixed(2);
    const threshDb = (-12 - (profile.compressionIntensity / 100) * 14).toFixed(1);
    filters.push(`acompressor=threshold=${threshDb}dB:ratio=${ratio}:attack=12:release=140:makeup=1.5`);
  }

  // 7. Loudness Normalization & True-Peak Limiting
  if (profile.loudnessNormEnabled) {
    const targetI = Math.max(-23, Math.min(-9, profile.outputLoudness)).toFixed(1);
    filters.push(`loudnorm=I=${targetI}:TP=-1.0:LRA=9`);
  }
  if (profile.distortionGuard) {
    filters.push('alimiter=limit=0.891:attack=2:release=50:level=disabled');
  }

  return filters.join(',');
}

/**
 * Channel-preserving mastering chain for already-panned multi-stem mixes.
 * Intentionally avoids Haas mono-summing, stereowiden crossfeed, and vocalCenter
 * side attenuation so L/R duet vocals and panned instruments stay cleanly separated.
 */
export function buildStemMasterFilterGraph(profile: ProcessingProfile): string {
  const filters: string[] = ['aformat=channel_layouts=stereo'];

  // 1. Channel-independent restoration
  if (profile.lowFreqCleanup) {
    filters.push('highpass=f=60:poles=2');
  }
  if (profile.hissHumRemoval) {
    const humHz = profile.humFrequency === 60 ? 60 : 50;
    filters.push(`equalizer=f=${humHz}:t=q:w=14:g=-22`);
    filters.push(`equalizer=f=${humHz * 2}:t=q:w=14:g=-14`);
    filters.push('highshelf=f=12000:g=-2.0');
  }
  if (profile.clickPopReduction > 0) {
    const threshold = Math.max(1.5, 6.5 - (profile.clickPopReduction / 100) * 4.5).toFixed(2);
    filters.push(`adeclick=t=${threshold}:w=55:o=75`);
  }
  if (profile.noiseReduction > 0) {
    const nrDb = Math.max(2, Math.round((profile.noiseReduction / 100) * 24));
    filters.push(`afftdn=nr=${nrDb}:nf=-50:tn=1`);
  }

  // 2. Channel-independent tonal shaping & 10-band EQ
  if (profile.bassEnhancement !== 0) {
    filters.push(`bass=g=${profile.bassEnhancement.toFixed(2)}:f=105:w=0.65`);
  }
  if (profile.trebleEnhancement !== 0) {
    filters.push(`treble=g=${profile.trebleEnhancement.toFixed(2)}:f=7500:w=0.65`);
  }
  if (profile.highFreqClarity > 0) {
    const presenceGain = ((profile.highFreqClarity / 100) * 3.2).toFixed(2);
    filters.push(`equalizer=f=3200:t=q:w=1.2:g=${presenceGain}`);
  }
  profile.eqBands.forEach((gain, idx) => {
    if (Math.abs(gain) >= 0.1) {
      const freq = EQ_FREQUENCIES[idx];
      filters.push(`equalizer=f=${freq}:t=q:w=1.41:g=${gain.toFixed(2)}`);
    }
  });

  // 3. Pure Mid/Side width scaling & balance (no crossfeed; never collapses panned stems when >= 100%)
  const widthPct = Math.max(0, Math.min(200, Number(profile.stereoWidth) || 100));
  const balanceVal = Math.max(-1, Math.min(1, (Number(profile.balance) || 0) / 50));
  const sideLev =
    widthPct < 100
      ? widthPct / 100
      : 1.0 + Math.min(0.45, ((widthPct - 100) / 100) * 0.45);
  if (Math.abs(sideLev - 1.0) > 0.01 || Math.abs(balanceVal) > 0.01) {
    filters.push(
      `stereotools=mlev=1.000:slev=${sideLev.toFixed(3)}:balance_out=${balanceVal.toFixed(3)}:softclip=1`
    );
  }

  // 4. Subtle channel-independent room ambience (aecho runs independently on L and R)
  const ambienceMix = Math.max(0, Math.min(1, (profile.reverb * 0.65 + profile.stereoAmbience * 0.35) / 100));
  if (ambienceMix > 0.08) {
    const d1 = (0.075 * ambienceMix).toFixed(3);
    const d2 = (0.05 * ambienceMix).toFixed(3);
    filters.push(`aecho=0.92:0.86:24|43:${d1}|${d2}`);
  }

  // 5. Linked stereo dynamics (average link preserves exact L/R gain ratio)
  if (profile.compressionIntensity > 0) {
    const ratio = (1.4 + (profile.compressionIntensity / 100) * 2.8).toFixed(2);
    const threshDb = (-14 - (profile.compressionIntensity / 100) * 12).toFixed(1);
    filters.push(
      `acompressor=threshold=${threshDb}dB:ratio=${ratio}:attack=12:release=140:makeup=1.25:link=average`
    );
  }

  // 6. Loudness normalization & true-peak limiting
  if (profile.loudnessNormEnabled) {
    const targetI = Math.max(-23, Math.min(-9, profile.outputLoudness)).toFixed(1);
    filters.push(`loudnorm=I=${targetI}:TP=-1.0:LRA=10`);
  }
  if (profile.distortionGuard) {
    filters.push('alimiter=limit=0.891:attack=2:release=50:level=disabled');
  }

  return filters.join(',');
}

export function getFormatCodecArgs(format: OutputFormat): {
  ext: string;
  codecArgs: string[];
} {
  switch (format) {
    case 'wav_16':
      return { ext: 'wav', codecArgs: ['-c:a', 'pcm_s16le'] };
    case 'wav_24':
      return { ext: 'wav', codecArgs: ['-c:a', 'pcm_s24le'] };
    case 'wav_32f':
      return { ext: 'wav', codecArgs: ['-c:a', 'pcm_f32le'] };
    case 'mp3_128':
      return { ext: 'mp3', codecArgs: ['-f', 'mp3', '-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3', '-write_xing', '1'] };
    case 'mp3_192':
      return { ext: 'mp3', codecArgs: ['-f', 'mp3', '-c:a', 'libmp3lame', '-b:a', '192k', '-id3v2_version', '3', '-write_xing', '1'] };
    case 'mp3_256':
      return { ext: 'mp3', codecArgs: ['-f', 'mp3', '-c:a', 'libmp3lame', '-b:a', '256k', '-id3v2_version', '3', '-write_xing', '1'] };
    case 'mp3_320':
      return { ext: 'mp3', codecArgs: ['-f', 'mp3', '-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3', '-write_xing', '1'] };
    case 'flac':
      return { ext: 'flac', codecArgs: ['-c:a', 'flac', '-compression_level', '5'] };
    case 'aac':
      return { ext: 'aac', codecArgs: ['-c:a', 'aac', '-b:a', '256k', '-f', 'adts'] };
    case 'm4a':
      return { ext: 'm4a', codecArgs: ['-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart'] };
  }
}

export async function processAudioExport(params: {
  inputPath: string;
  outputPath: string;
  profile: ProcessingProfile;
  exportConfig: ExportConfig;
  sourceDuration: number;
  sourceSampleRate: number;
  sourceChannels: number;
  isDualMono: boolean;
  onProgress?: (pct: number) => void;
}): Promise<void> {
  const {
    inputPath,
    outputPath,
    profile,
    exportConfig,
    sourceDuration,
    sourceSampleRate,
    sourceChannels,
    isDualMono,
    onProgress,
  } = params;

  const filterGraph = buildFfmpegFilterGraph(profile, sourceChannels, isDualMono);
  const { codecArgs } = getFormatCodecArgs(exportConfig.format);

  const args: string[] = [
    '-y',
    '-i', inputPath,
    '-vn',
    '-af', filterGraph,
    '-ac', '2',
  ];

  // Always emit target sample rate when loudnorm is active (FFmpeg loudnorm upsamples internally to 192 kHz)
  if (exportConfig.sampleRate !== sourceSampleRate || profile.loudnessNormEnabled) {
    args.push('-ar', String(exportConfig.sampleRate));
  }

  args.push(...codecArgs, outputPath);

  await new Promise<void>((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { shell: false });
    let errLog = '';

    proc.stderr.on('data', (chunk: Buffer) => {
      const str = chunk.toString();
      errLog += str;
      const timeMatch = str.match(/time=(\d+):(\d+):(\d+\.\d+)/);
      if (timeMatch && sourceDuration > 0 && onProgress) {
        const secs =
          Number.parseInt(timeMatch[1], 10) * 3600 +
          Number.parseInt(timeMatch[2], 10) * 60 +
          Number.parseFloat(timeMatch[3]);
        const pct = Math.min(99, Math.max(1, Math.round((secs / sourceDuration) * 100)));
        onProgress(pct);
      }
    });

    proc.on('close', (code) => {
      if (code === 0) {
        onProgress?.(100);
        resolve();
      } else {
        reject(new Error(`FFmpeg export failed (exit ${code}): ${errLog.slice(-400)}`));
      }
    });

    proc.on('error', (err) => {
      reject(err);
    });
  });
}
