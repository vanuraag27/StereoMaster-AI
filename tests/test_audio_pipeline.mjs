import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeAudioFile,
  ensureSampleFiles,
  getFormatCodecArgs,
  SAMPLES_DIR,
} from '../server/audioEngine.ts';
import {
  getAvailableAiModels,
  mixStemsAndExport,
  separateAudioStems,
  validateMixQuality,
} from '../server/stemEngine.ts';
import { DEFAULT_PROFILE } from '../src/types/audio.ts';

const TMP_DIR = '/tmp/aiss_pipeline_test';
fs.rmSync(TMP_DIR, { recursive: true, force: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

function runFfmpeg(args) {
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { stdio: 'pipe' });
}

function probeSampleRate(audioPath) {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', audioPath],
    { encoding: 'utf8' }
  ).trim();
  return Number.parseInt(out, 10);
}

function measureStereoSliceLr(audioPath, startSec, durSec) {
  const raw = execFileSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-ss', String(startSec),
      '-t', String(durSec),
      '-i', audioPath,
      '-ac', '2',
      '-ar', '16000',
      '-f', 'f32le',
      'pipe:1',
    ],
    { maxBuffer: 10 * 1024 * 1024 }
  );
  let sumL = 0;
  let sumR = 0;
  const frames = Math.floor(raw.length / 8);
  for (let i = 0; i < frames; i++) {
    const l = raw.readFloatLE(i * 8);
    const r = raw.readFloatLE(i * 8 + 4);
    sumL += l * l;
    sumR += r * r;
  }
  const leftRms = Math.sqrt(sumL / Math.max(1, frames));
  const rightRms = Math.sqrt(sumR / Math.max(1, frames));
  const diffDb = 20 * Math.log10((leftRms + 1e-9) / (rightRms + 1e-9));
  return { leftRms, rightRms, diffDb };
}

function measureChannelStats(stereoPath) {
  const diffRaw = execFileSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-i', stereoPath,
      '-af', 'pan=mono|c0=0.5*c0-0.5*c1',
      '-f', 'f32le',
      '-ar', '8000',
      'pipe:1',
    ],
    { maxBuffer: 10 * 1024 * 1024 }
  );
  const monoRaw = execFileSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-i', stereoPath,
      '-ac', '2',
      '-f', 'f32le',
      '-ar', '8000',
      'pipe:1',
    ],
    { maxBuffer: 20 * 1024 * 1024 }
  );

  let diffSq = 0;
  const diffCount = Math.floor(diffRaw.length / 4);
  for (let i = 0; i < diffCount; i++) {
    const s = diffRaw.readFloatLE(i * 4);
    diffSq += s * s;
  }
  const diffRms = Math.sqrt(diffSq / Math.max(1, diffCount));

  let maxAbs = 0;
  let sumSq = 0;
  const totalSamples = Math.floor(monoRaw.length / 4);
  for (let i = 0; i < totalSamples; i++) {
    const s = monoRaw.readFloatLE(i * 4);
    const a = Math.abs(s);
    if (a > maxAbs) maxAbs = a;
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, totalSamples));
  return { diffRms, maxAbs, rms };
}

console.log('1. Preparing sample audio fixtures for all 8 acoustic scenarios...');
await ensureSampleFiles();

const fixtures = [
  {
    id: 'test_sc1_mono_vocal',
    name: 'Scenario 1: Mono Vocal',
    expectedClass: 'True Mono',
    create: (out) =>
      runFfmpeg([
        '-f', 'lavfi', '-i', "sine=f=240:d=3,aeval='0.45*sin(2*PI*240*t)+0.25*sin(2*PI*720*t)+0.15*sin(2*PI*1800*t)'",
        '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', out,
      ]),
    ext: '.wav',
  },
  {
    id: 'test_sc2_mono_bollywood',
    name: 'Scenario 2: Mono Bollywood Song',
    expectedClass: 'True Mono',
    existingPath: path.join(SAMPLES_DIR, 'sample_bollywood_ensemble_mono.wav'),
    ext: '.wav',
  },
  {
    id: 'test_sc3_indian_classical',
    name: 'Scenario 3: Mono Indian Classical (Tabla + Flute)',
    expectedClass: 'True Mono',
    create: (out) =>
      runFfmpeg([
        '-f', 'lavfi', '-i', "aevalsrc='0.38*sin(2*PI*145*t)*exp(-4*(t-floor(t*2)/2))+0.28*sin(2*PI*1180*t)':s=44100:d=3",
        '-ac', '1', '-c:a', 'pcm_s16le', out,
      ]),
    ext: '.wav',
  },
  {
    id: 'test_sc4_guitar_drums',
    name: 'Scenario 4: Mono Guitar + Drums',
    expectedClass: 'True Mono',
    create: (out) =>
      runFfmpeg([
        '-f', 'lavfi', '-i', "aevalsrc='0.35*sin(2*PI*330*t)+0.22*sin(2*PI*660*t)+0.4*sin(2*PI*4200*t)*exp(-12*(t*4-floor(t*4)))':s=44100:d=3",
        '-ac', '1', '-c:a', 'pcm_s16le', out,
      ]),
    ext: '.wav',
  },
  {
    id: 'test_sc5_multi_instrument',
    name: 'Scenario 5: Complex Multi-Instrument Mono',
    expectedClass: 'True Mono',
    create: (out) =>
      runFfmpeg([
        '-f', 'lavfi', '-i', "aevalsrc='0.3*sin(2*PI*85*t)+0.3*sin(2*PI*290*t)+0.2*sin(2*PI*1450*t)+0.15*sin(2*PI*4500*t)':s=44100:d=3",
        '-ac', '1', '-c:a', 'pcm_s16le', out,
      ]),
    ext: '.wav',
  },
  {
    id: 'test_sc6_low_mp3',
    name: 'Scenario 6: Low-Quality Mono MP3',
    expectedClass: 'True Mono',
    create: (out) =>
      runFfmpeg([
        '-f', 'lavfi', '-i', "aevalsrc='0.35*sin(2*PI*220*t)+0.2*sin(2*PI*880*t)':s=44100:d=3",
        '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', out,
      ]),
    ext: '.mp3',
  },
  {
    id: 'test_sc7_hq_wav_48k',
    name: 'Scenario 7: High-Quality 48kHz 24-bit Mono WAV',
    expectedClass: 'True Mono',
    create: (out) =>
      runFfmpeg([
        '-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*310*t)+0.25*sin(2*PI*1240*t)':s=48000:d=3",
        '-ac', '1', '-c:a', 'pcm_s24le', out,
      ]),
    ext: '.wav',
  },
  {
    id: 'test_sc8_stereo_input',
    name: 'Scenario 8: Native Stereo Input File',
    expectedClass: 'Stereo',
    create: (out) =>
      runFfmpeg([
        '-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*260*t)|0.4*sin(2*PI*520*t)':s=44100:d=3",
        '-ac', '2', '-c:a', 'pcm_s16le', out,
      ]),
    ext: '.wav',
  },
];

const modelsInfo = await getAvailableAiModels();
assert.ok(modelsInfo.models.length >= 3, 'Expected at least 3 AI model options');
console.log(`AI Runtime detected: CUDA=${modelsInfo.hardware.cudaGpu}, Demucs=${modelsInfo.hardware.demucsInstalled}`);

for (const sc of fixtures) {
  const filePath = sc.existingPath || path.join(TMP_DIR, `${sc.id}${sc.ext}`);
  if (sc.create) sc.create(filePath);
  const stat = fs.statSync(filePath);

  const analysis = await analyzeAudioFile(filePath, sc.id, path.basename(filePath), stat.size, false);
  assert.equal(analysis.channelClassification, sc.expectedClass, `${sc.name}: wrong channel classification`);
  assert.ok(analysis.duration > 2.0, `${sc.name}: invalid duration`);

  const sep = await separateAudioStems({
    inputPath: filePath,
    fileId: sc.id,
    sourceRmsDb: analysis.rmsDb,
    modelId: 'hybrid_spectral_dsp',
  });
  assert.equal(sep.stems.length, 11, `${sc.name}: expected 11 stem channels`);

  const vocals = sep.stems.find((s) => s.id === 'vocals');
  const tabla = sep.stems.find((s) => s.id === 'tabla');
  const guitar = sep.stems.find((s) => s.id === 'guitar');
  const bass = sep.stems.find((s) => s.id === 'bass');
  assert.equal(vocals.pan, 0, `${sc.name}: Main vocals must default to Centre (0)`);
  assert.equal(bass.pan, 0, `${sc.name}: Bass must default to Centre (0)`);
  assert.ok(tabla.pan < 0, `${sc.name}: Tabla must default Left`);
  assert.ok(guitar.pan > 0, `${sc.name}: Acoustic Guitar must default Right`);

  const outWav = path.join(TMP_DIR, `${sc.id}_out.wav`);
  await mixStemsAndExport({
    fileId: sc.id,
    inputPath: filePath,
    outputPath: outWav,
    stems: sep.stems,
    profile: DEFAULT_PROFILE,
    exportConfig: {
      format: 'wav_24',
      sampleRate: analysis.sampleRate === 48000 ? 48000 : 44100,
      outputFolderLabel: 'Test',
      fileNameSuffix: '_test',
      exportTarget: 'stereo_mix',
    },
    sourceDuration: analysis.duration,
    sourceSampleRate: analysis.sampleRate,
  });

  const expectedSr = analysis.sampleRate === 48000 ? 48000 : 44100;
  assert.equal(probeSampleRate(outWav), expectedSr, `${sc.name}: sample rate drift (expected ${expectedSr})`);
  const stats = measureChannelStats(outWav);
  assert.ok(stats.rms > 0.01, `${sc.name}: rendered audio is silent!`);
  assert.ok(stats.diffRms > 0.002, `${sc.name}: L & R channels must not be identical dual-mono`);
  assert.ok(stats.maxAbs <= 1.0, `${sc.name}: clipping detected (${stats.maxAbs})`);

  const report = await validateMixQuality({
    fileId: sc.id,
    inputPath: filePath,
    stems: sep.stems,
    profile: DEFAULT_PROFILE,
    exportConfig: {
      format: 'wav_24',
      sampleRate: 44100,
      outputFolderLabel: 'Test',
      fileNameSuffix: '_test',
    },
    sourceDuration: analysis.duration,
    sourceSampleRate: analysis.sampleRate,
  });
  assert.ok(report.passed, `${sc.name}: quality validation failed: ${report.warnings.join('; ')}`);
  assert.ok(!report.silenceOrDropoutDetected, `${sc.name}: unexpected silence`);
  console.log(`  [PASS] ${sc.name} -> diffRms=${stats.diffRms.toFixed(4)}, maxPeak=${stats.maxAbs.toFixed(3)}, LUFS=${report.integratedLufs}`);
}

// Verify multi-format export compatibility (WAV 16/24/32f, MP3 192/256/320, FLAC) + Left/Right Channel Solo exports
console.log('2. Verifying multi-format exports & Left/Right solo channel exports...');
const bollyPath = path.join(SAMPLES_DIR, 'sample_bollywood_ensemble_mono.wav');
const bollySep = await separateAudioStems({
  inputPath: bollyPath,
  fileId: 'test_sc2_mono_bollywood',
  sourceRmsDb: -16,
  modelId: 'hybrid_spectral_dsp',
});

const formatsToTest = /** @type {OutputFormat[]} */ ([
  'wav_16', 'wav_24', 'wav_32f', 'mp3_192', 'mp3_256', 'mp3_320', 'flac',
]);

for (const fmt of formatsToTest) {
  const { ext } = getFormatCodecArgs(fmt);
  const outPath = path.join(TMP_DIR, `format_check_${fmt}.${ext}`);
  await mixStemsAndExport({
    fileId: 'test_sc2_mono_bollywood',
    inputPath: bollyPath,
    outputPath: outPath,
    stems: bollySep.stems,
    profile: DEFAULT_PROFILE,
    exportConfig: {
      format: fmt,
      sampleRate: 44100,
      outputFolderLabel: 'Test',
      fileNameSuffix: '_test',
      exportTarget: 'stereo_mix',
    },
    sourceDuration: 4.5,
    sourceSampleRate: 44100,
  });
  const s = fs.statSync(outPath);
  assert.ok(s.size > 4000, `Export format ${fmt} produced invalid file size (${s.size})`);
  assert.equal(probeSampleRate(outPath), 44100, `Export format ${fmt} drifted from 44100 Hz`);
  console.log(`  [PASS] Format ${fmt} (${s.size} bytes, 44100 Hz)`);
}

// 3. Verify Auto Solo / Duet Vocal Routing (solo detection, duet detection, L/R split, overlap center-blending)
console.log('3. Verifying Auto Solo / Duet Vocal Routing...');
const { updateVocalRoutingSplit } = await import('../server/stemEngine.ts');

function measureMonoSliceRms(wavPath, startSec, durSec) {
  const raw = execFileSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-ss', String(startSec),
      '-t', String(durSec),
      '-i', wavPath,
      '-ac', '1',
      '-ar', '16000',
      '-f', 'f32le',
      'pipe:1',
    ],
    { maxBuffer: 10 * 1024 * 1024 }
  );
  let sumSq = 0;
  const n = Math.floor(raw.length / 4);
  for (let i = 0; i < n; i++) {
    const s = raw.readFloatLE(i * 4);
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / Math.max(1, n));
}

// 3a. Solo mono vocal -> must detect 'solo' and keep confidence within honest cap
const soloDuetTestId = 'test_vr_solo';
const soloPath = path.join(TMP_DIR, `${soloDuetTestId}.wav`);
runFfmpeg([
  '-f', 'lavfi', '-i',
  "aevalsrc='0.45*sin(2*PI*155*t+2.3*sin(2*PI*0.7*t))+0.28*sin(2*(2*PI*155*t+2.3*sin(2*PI*0.7*t)))+0.16*sin(3*(2*PI*155*t+2.3*sin(2*PI*0.7*t)))':s=44100:d=4",
  '-ac', '1', '-c:a', 'pcm_s16le', soloPath,
]);
const soloSep = await separateAudioStems({
  inputPath: soloPath,
  fileId: soloDuetTestId,
  sourceRmsDb: -12,
  modelId: 'hybrid_spectral_dsp',
  centerBlendOverlaps: true,
});
assert.equal(soloSep.vocalRouting.detectedType, 'solo', `Expected solo detection, got ${soloSep.vocalRouting.detectedType} (${soloSep.vocalRouting.detectionNote})`);
assert.equal(soloSep.duetStems.length, 2, 'Expected 2 duet stem descriptors ready for manual override');
assert.ok(soloSep.vocalRouting.confidence <= 88, 'Confidence must stay within honest cap');
console.log(`  [PASS] Solo Vocal -> detected=${soloSep.vocalRouting.detectedType} (${soloSep.vocalRouting.confidence}%)`);

// 3b. Alternating + overlapping male (130 Hz) & female (295 Hz) mono duet:
//   0.0 - 2.0s: Vocalist 1 (130 Hz + harmonics)
//   2.0 - 4.0s: Vocalist 2 (295 Hz + harmonics)
//   4.0 - 5.5s: Both singing simultaneously (overlap)
const duetTestId = 'test_vr_duet';
const duetPath = path.join(TMP_DIR, `${duetTestId}.wav`);
runFfmpeg([
  '-f', 'lavfi', '-i',
  "aevalsrc='if(lt(t\\,2)\\,0.42*sin(2*PI*130*t)+0.32*sin(2*PI*260*t)+0.22*sin(2*PI*390*t)+0.14*sin(2*PI*520*t)\\,if(lt(t\\,4)\\,0.42*sin(2*PI*295*t)+0.30*sin(2*PI*590*t)+0.18*sin(2*PI*885*t)+0.10*sin(2*PI*1180*t)\\,0.28*sin(2*PI*130*t)+0.22*sin(2*PI*260*t)+0.16*sin(2*PI*390*t)+0.28*sin(2*PI*295*t)+0.22*sin(2*PI*590*t)+0.14*sin(2*PI*885*t)))':s=44100:d=5.5",
  '-ac', '1', '-c:a', 'pcm_s16le', duetPath,
]);
const duetSep = await separateAudioStems({
  inputPath: duetPath,
  fileId: duetTestId,
  sourceRmsDb: -12,
  modelId: 'hybrid_spectral_dsp',
  centerBlendOverlaps: true,
});
assert.equal(duetSep.vocalRouting.detectedType, 'duet', `Expected duet detection, got ${duetSep.vocalRouting.detectedType} (${duetSep.vocalRouting.detectionNote})`);
assert.ok(duetSep.vocalRouting.confidence >= 52 && duetSep.vocalRouting.confidence <= 88, `Unexpected duet confidence: ${duetSep.vocalRouting.confidence}`);
assert.ok(duetSep.vocalRouting.overlapPct >= 10, `Expected overlap to be detected, got ${duetSep.vocalRouting.overlapPct}%`);

const duetDir = path.resolve(process.cwd(), 'data', 'stems', duetTestId);
const v1Wav = path.join(duetDir, 'vocalist_1.wav');
const v2Wav = path.join(duetDir, 'vocalist_2.wav');
assert.ok(fs.existsSync(v1Wav) && fs.existsSync(v2Wav), 'Duet WAV stems missing');

// Turn 1 (0.4-1.6s): Vocalist 1 dominates
const t1V1 = measureMonoSliceRms(v1Wav, 0.4, 1.2);
const t1V2 = measureMonoSliceRms(v2Wav, 0.4, 1.2);
assert.ok(t1V1 > t1V2 * 4, `Turn 1 should route to V1 (v1=${t1V1.toFixed(4)}, v2=${t1V2.toFixed(4)})`);

// Turn 2 (2.4-3.6s): Vocalist 2 dominates
const t2V1 = measureMonoSliceRms(v1Wav, 2.4, 1.2);
const t2V2 = measureMonoSliceRms(v2Wav, 2.4, 1.2);
assert.ok(t2V2 > t2V1 * 4, `Turn 2 should route to V2 (v1=${t2V1.toFixed(4)}, v2=${t2V2.toFixed(4)})`);

// Overlap (4.3-5.2s) with centerBlendOverlaps=true: balanced between V1 and V2 (renders centered)
const ovV1 = measureMonoSliceRms(v1Wav, 4.3, 0.9);
const ovV2 = measureMonoSliceRms(v2Wav, 4.3, 0.9);
const ovRatio = Math.min(ovV1, ovV2) / Math.max(ovV1, ovV2);
assert.ok(ovRatio >= 0.72, `Overlap with center-blend ON should balance V1/V2 (v1=${ovV1.toFixed(4)}, v2=${ovV2.toFixed(4)}, ratio=${ovRatio.toFixed(2)})`);

// Verify exporting the FULL routed 12-stem duet mix (duet vocals + 10 non-lead instrument stems)
const nonLeadDuetStems = duetSep.stems.filter(
  (s) => s.id !== 'vocals' && s.id !== 'vocalist_1' && s.id !== 'vocalist_2'
);
const fullDuetStems = [
  ...duetSep.duetStems.map((s) => (s.id === 'vocalist_1' ? { ...s, pan: -88 } : { ...s, pan: 88 })),
  ...nonLeadDuetStems,
];
assert.equal(fullDuetStems.length, 12, 'Expected full 12-stem routed duet mix');

const duetExportPath = path.join(TMP_DIR, 'duet_mix_out.wav');
await mixStemsAndExport({
  fileId: duetTestId,
  inputPath: duetPath,
  outputPath: duetExportPath,
  stems: fullDuetStems,
  profile: DEFAULT_PROFILE,
  exportConfig: {
    format: 'wav_16',
    sampleRate: 44100,
    outputFolderLabel: 'Test',
    fileNameSuffix: '_duet',
    exportTarget: 'stereo_mix',
  },
  sourceDuration: 5.5,
  sourceSampleRate: 44100,
});
assert.ok(fs.statSync(duetExportPath).size > 20000, 'Duet export failed');
assert.equal(probeSampleRate(duetExportPath), 44100, 'Duet export sample rate drifted from 44100 Hz');

const t1Mix = measureStereoSliceLr(duetExportPath, 0.4, 1.2);
const t2Mix = measureStereoSliceLr(duetExportPath, 2.4, 1.2);
const ovMix = measureStereoSliceLr(duetExportPath, 4.3, 0.9);
assert.ok(t1Mix.diffDb >= 8, `Full 12-stem duet Turn 1 must clearly favor Left (got ${t1Mix.diffDb.toFixed(1)} dB)`);
assert.ok(t2Mix.diffDb <= -8, `Full 12-stem duet Turn 2 must clearly favor Right (got ${t2Mix.diffDb.toFixed(1)} dB)`);
assert.ok(Math.abs(ovMix.diffDb) <= 5.0, `Full 12-stem duet overlap with center-blend should stay near center (got ${ovMix.diffDb.toFixed(1)} dB)`);

const splitOff = await updateVocalRoutingSplit({
  fileId: duetTestId,
  sourceRmsDb: -12,
  centerBlendOverlaps: false,
  forceRegenerate: true,
});
assert.equal(splitOff.vocalRouting.centerBlendApplied, false, 'Expected centerBlendApplied=false after update');
assert.ok(splitOff.vocalRouting.songPlan && splitOff.vocalRouting.songPlan.vocalSegments.length > 0, 'Expected songPlan after toggling centerBlendOverlaps');
console.log(
  `  [PASS] Duet Vocal (12-stem full mix) -> detected=${duetSep.vocalRouting.detectedType} (${duetSep.vocalRouting.confidence}%), V1~${duetSep.vocalRouting.vocalist1Hz}Hz, V2~${duetSep.vocalRouting.vocalist2Hz}Hz, overlap=${duetSep.vocalRouting.overlapPct}%, centerBlendRatio=${ovRatio.toFixed(2)}, T1=${t1Mix.diffDb.toFixed(1)}dB L, T2=${t2Mix.diffDb.toFixed(1)}dB, OV=${ovMix.diffDb.toFixed(1)}dB`
);

// 3c. Full-song 36s multi-instrument duet smoothness stress test:
//   0.0-0.5s: intro bed
//   0.5-9.8s: V1 (175 Hz) with 0.35s breath at 4.00-4.35s AND 180 ms high spike (410 Hz) at 7.00-7.18s
//   9.8-17.2s: 7.4s pure instrumental interlude (chordal strings + plucked guitar + jumping flute + tabla + bass)
//   17.2-27.8s: V2 (385 Hz) with 0.35s breath at 22.00-22.35s
//   27.8-31.4s: 3.6s simultaneous overlap (175 + 385 Hz)
//   31.4-35.6s: V1 (175 Hz)
const stressId = 'test_vr_stress36';
const stressPath = path.join(TMP_DIR, `${stressId}.wav`);
{
  const sr = 44100;
  const dur = 36;
  const n = sr * dur;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);

  const arpNotes = [261.6, 329.6, 392.0, 493.9];
  const fluteNotes = [587.3, 659.3, 784.0, 880.0, 740.0, 523.3];
  const rampEnv = (t, a, b, fade = 0.03) => {
    if (t <= a || t >= b) return 0;
    if (t < a + fade) return (t - a) / fade;
    if (t > b - fade) return (b - t) / fade;
    return 1;
  };
  let phV1 = 0;
  let phV2 = 0;
  let phSpike = 0;
  let phFlute = 0;
  const twoPi = Math.PI * 2;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const isInterlude = t >= 9.8 && t <= 17.2;

    // Continuous sub-bass
    const bassF = Math.floor(t / 4) % 2 === 0 ? 68 : 82;
    let s = 0.13 * Math.sin(twoPi * bassF * t);

    // Continuous tabla pulse every 0.5s
    const dtT = t - Math.floor(t * 2) * 0.5;
    s += 0.11 * Math.exp(-18 * dtT) * (Math.sin(twoPi * 185 * t) + 0.55 * Math.sin(twoPi * 310 * t));

    // Hi-hat tick every 0.25s
    const dtH = t - Math.floor(t * 4) * 0.25;
    s += 0.045 * Math.exp(-45 * dtH) * Math.sin(twoPi * 5200 * t);

    // Plucked guitar arpeggio
    const gF = arpNotes[Math.floor(t * 2) % arpNotes.length];
    s += (isInterlude ? 0.075 : 0.04) * Math.exp(-5 * dtT) * (Math.sin(twoPi * gF * t) + 0.45 * Math.sin(twoPi * gF * 2 * t));

    // Sustained violin/strings chord pad (broader & richer during interlude)
    const strAmp = isInterlude ? 0.068 : 0.028;
    s += strAmp * (Math.sin(twoPi * 392 * t) + 0.85 * Math.sin(twoPi * 494 * t) + 0.7 * Math.sin(twoPi * 622 * t) + 0.55 * Math.sin(twoPi * 740 * t));

    // Interlude jumping flute fill (erratic melody + breathy overtone)
    const flEnv = rampEnv(t, 10.1, 16.9, 0.15);
    const flF = fluteNotes[Math.floor(t / 0.35) % fluteNotes.length];
    phFlute += (twoPi * flF) / sr;
    if (flEnv > 0) {
      s += 0.11 * flEnv * (Math.sin(phFlute) + 0.3 * Math.sin(phFlute * 2));
    }

    // V1 (175 Hz + subtle vibrato)
    const fV1 = 175 * (1 + 0.012 * Math.sin(twoPi * 5.2 * t));
    phV1 += (twoPi * fV1) / sr;
    let gV1 = Math.max(rampEnv(t, 0.5, 9.8), rampEnv(t, 27.8, 35.6));
    if (t >= 4.0 && t <= 4.35) gV1 = 0; // 0.35s breath pause
    if (t >= 7.0 && t <= 7.18) gV1 *= 0.12; // dip during 180 ms glitch spike
    if (gV1 > 0) {
      const overlapScale = t >= 27.8 && t <= 31.4 ? 0.72 : 1.0;
      s += 0.22 * gV1 * overlapScale * (
        Math.sin(phV1) + 0.72 * Math.sin(phV1 * 2) + 0.52 * Math.sin(phV1 * 3) +
        0.35 * Math.sin(phV1 * 4) + 0.22 * Math.sin(phV1 * 5) + 0.14 * Math.sin(phV1 * 6)
      );
    }

    // 180 ms high octave/flute spike inside V1 verse (must NOT flip channel!)
    const gSpike = rampEnv(t, 7.0, 7.18, 0.015);
    phSpike += (twoPi * 410) / sr;
    if (gSpike > 0) {
      s += 0.22 * gSpike * (Math.sin(phSpike) + 0.65 * Math.sin(phSpike * 2) + 0.4 * Math.sin(phSpike * 3));
    }

    // V2 (385 Hz + subtle vibrato)
    const fV2 = 385 * (1 + 0.012 * Math.sin(twoPi * 5.6 * t));
    phV2 += (twoPi * fV2) / sr;
    let gV2 = rampEnv(t, 17.2, 31.4);
    if (t >= 22.0 && t <= 22.35) gV2 = 0; // 0.35s breath pause
    if (gV2 > 0) {
      const overlapScale = t >= 27.8 && t <= 31.4 ? 0.72 : 1.0;
      s += 0.22 * gV2 * overlapScale * (
        Math.sin(phV2) + 0.68 * Math.sin(phV2 * 2) + 0.45 * Math.sin(phV2 * 3) +
        0.28 * Math.sin(phV2 * 4) + 0.16 * Math.sin(phV2 * 5)
      );
    }

    const clamped = Math.max(-0.98, Math.min(0.98, s));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  fs.writeFileSync(stressPath, buf);
}

const t0Stress = Date.now();
const stressSep = await separateAudioStems({
  inputPath: stressPath,
  fileId: stressId,
  sourceRmsDb: -14,
  modelId: 'hybrid_spectral_dsp',
  centerBlendOverlaps: true,
});
const stressMs = Date.now() - t0Stress;
const plan36 = stressSep.vocalRouting.songPlan;
assert.ok(plan36, 'Expected songPlan on 36s stress test');
console.log(
  `  [INFO] 36s stress plan (${stressMs} ms): type=${plan36.detectedType}, conf=${plan36.confidence}%, V1=${plan36.vocalist1Hz}Hz, V2=${plan36.vocalist2Hz}Hz, cues=${plan36.vocalSegments.length}, transitions=${plan36.plannedTransitions}, flickersSmoothed=${plan36.suppressedFlickers}, instSpans=${plan36.instrumentSpans.filter((x) => x.activePct > 0).length}`
);
console.log(
  '  [INFO] 36s vocal cues:',
  plan36.vocalSegments.map((s) => `${s.startSec}-${s.endSec}s:${s.role}`).join(' | ')
);

assert.equal(plan36.detectedType, 'duet', `36s stress test must detect duet, got ${plan36.detectedType}`);
assert.ok(plan36.vocalSegments.length <= 9, `Expected compact smoothed cue plan (<=9 segments), got ${plan36.vocalSegments.length}`);
assert.ok(plan36.suppressedFlickers >= 1, `Expected suppressedFlickers >= 1, got ${plan36.suppressedFlickers}`);
assert.ok(plan36.instrumentSpans.filter((x) => x.activePct > 0).length >= 3, 'Expected >= 3 active instrument spans');
assert.ok(plan36.vocalSegments.some((s) => s.role === 'instrumental' && s.startSec <= 12.5 && s.endSec >= 15.0), 'Expected instrumental interlude cue during 10-17s');

const stressDir = path.resolve(process.cwd(), 'data', 'stems', stressId);
const sV1Wav = path.join(stressDir, 'vocalist_1.wav');
const sV2Wav = path.join(stressDir, 'vocalist_2.wav');
// Verify ZERO mid-phrase channel flips across every 0.5s slice inside V1 (1.0-9.0s) and V2 (18.0-27.0s)
let v1Flips = 0;
for (let t = 1.0; t < 9.0; t += 0.5) {
  const r1 = measureMonoSliceRms(sV1Wav, t, 0.5);
  const r2 = measureMonoSliceRms(sV2Wav, t, 0.5);
  if (r1 > 0.005 || r2 > 0.005) {
    if (r1 <= r2 * 2.5) {
      v1Flips++;
      console.log(`    [WARN] V1 slice flip at ${t.toFixed(1)}s: v1=${r1.toFixed(4)} v2=${r2.toFixed(4)}`);
    }
  }
}
assert.equal(v1Flips, 0, `Expected 0 mid-phrase flips during V1 verse (1-9s, including breath & 180ms glitch), got ${v1Flips}`);

let v2Flips = 0;
for (let t = 18.0; t < 27.0; t += 0.5) {
  const r1 = measureMonoSliceRms(sV1Wav, t, 0.5);
  const r2 = measureMonoSliceRms(sV2Wav, t, 0.5);
  if (r1 > 0.005 || r2 > 0.005) {
    if (r2 <= r1 * 2.5) {
      v2Flips++;
      console.log(`    [WARN] V2 slice flip at ${t.toFixed(1)}s: v1=${r1.toFixed(4)} v2=${r2.toFixed(4)}`);
    }
  }
}
assert.equal(v2Flips, 0, `Expected 0 mid-phrase flips during V2 verse (18-27s, including breath), got ${v2Flips}`);

// Verify full 12-stem export intra-phrase L/R smoothness & interlude balance
const stressExportPath = path.join(TMP_DIR, 'stress36_mix.wav');
const stressMixStems = [
  ...stressSep.duetStems.map((s) => (s.id === 'vocalist_1' ? { ...s, pan: -92 } : { ...s, pan: 92 })),
  ...stressSep.stems.filter((s) => s.id !== 'vocals' && s.id !== 'vocalist_1' && s.id !== 'vocalist_2'),
];
await mixStemsAndExport({
  fileId: stressId,
  inputPath: stressPath,
  outputPath: stressExportPath,
  stems: stressMixStems,
  profile: DEFAULT_PROFILE,
  exportConfig: { format: 'wav_16', sampleRate: 44100, outputFolderLabel: 'Test', fileNameSuffix: '_stress', exportTarget: 'stereo_mix' },
  sourceDuration: 36,
  sourceSampleRate: 44100,
});
const v1MixDiffs = [];
for (let t = 1.0; t < 9.0; t += 1.0) {
  if (t === 4.0 || t === 7.0) continue; // breath/glitch windows
  v1MixDiffs.push(measureStereoSliceLr(stressExportPath, t, 0.8).diffDb);
}
const v2MixDiffs = [];
for (let t = 18.0; t < 27.0; t += 1.0) {
  if (t === 22.0) continue;
  v2MixDiffs.push(measureStereoSliceLr(stressExportPath, t, 0.8).diffDb);
}
const stdOf = (arr) => {
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return { mean: m, std: Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length) };
};
const v1Stat = stdOf(v1MixDiffs);
const v2Stat = stdOf(v2MixDiffs);
const interludeStat = measureStereoSliceLr(stressExportPath, 11.5, 4.0);
assert.ok(v1MixDiffs.every((d) => d > 2.5), `V1 mix L/R must stay consistently Left (diffs=${v1MixDiffs.map((x) => x.toFixed(1)).join(',')})`);
assert.ok(v2MixDiffs.every((d) => d < -2.5), `V2 mix L/R must stay consistently Right (diffs=${v2MixDiffs.map((x) => x.toFixed(1)).join(',')})`);
assert.ok(v1Stat.std < 2.5 && v2Stat.std < 2.5, `Intra-phrase L/R jitter too high (v1Std=${v1Stat.std.toFixed(2)}, v2Std=${v2Stat.std.toFixed(2)})`);
console.log(
  `  [PASS] 36s Smoothness Stress -> V1=${v1Stat.mean.toFixed(1)}±${v1Stat.std.toFixed(2)} dB (0 flips), V2=${v2Stat.mean.toFixed(1)}±${v2Stat.std.toFixed(2)} dB (0 flips), Interlude=${interludeStat.diffDb.toFixed(1)} dB`
);

// Verify rescanAudio: true produces a valid fresh songPlan from isolated vocals.wav
const rescanned = await updateVocalRoutingSplit({
  fileId: duetTestId,
  sourceRmsDb: -12,
  centerBlendOverlaps: true,
  forceRegenerate: true,
  rescanAudio: true,
});
assert.ok(rescanned.vocalRouting.songPlan && rescanned.vocalRouting.songPlan.vocalSegments.length > 0, 'Expected songPlan after rescanAudio=true');
assert.equal(rescanned.vocalRouting.detectedType, 'duet', `Expected duet after isolated vocals rescan, got ${rescanned.vocalRouting.detectedType}`);
console.log(`  [PASS] rescanAudio=true -> detected=${rescanned.vocalRouting.detectedType} (${rescanned.vocalRouting.songPlan.vocalSegments.length} cues)`);

// Verify spoken podcast sample stays classified as 'solo' (no false duet!)
const podcastId = 'test_vr_podcast';
const podcastPath = path.join(SAMPLES_DIR, 'sample_spoken_podcast_mono.wav');
if (fs.existsSync(podcastPath)) {
  const podSep = await separateAudioStems({
    inputPath: podcastPath,
    fileId: podcastId,
    sourceRmsDb: -16,
    modelId: 'hybrid_spectral_dsp',
    centerBlendOverlaps: true,
  });
  assert.equal(podSep.vocalRouting.detectedType, 'solo', `Spoken podcast must detect solo, got ${podSep.vocalRouting.detectedType}`);
  console.log(`  [PASS] Spoken Podcast -> detected=${podSep.vocalRouting.detectedType} (${podSep.vocalRouting.confidence}%)`);
}

// Clean up temporary test stem caches in data/stems created for test_sc* and test_vr*
const stemsBase = path.resolve(process.cwd(), 'data', 'stems');
for (const sc of fixtures) {
  fs.rmSync(path.join(stemsBase, sc.id), { recursive: true, force: true });
}
fs.rmSync(path.join(stemsBase, soloDuetTestId), { recursive: true, force: true });
fs.rmSync(path.join(stemsBase, duetTestId), { recursive: true, force: true });
fs.rmSync(path.join(stemsBase, stressId), { recursive: true, force: true });
fs.rmSync(path.join(stemsBase, podcastId), { recursive: true, force: true });
fs.rmSync(TMP_DIR, { recursive: true, force: true });
console.log('ALL 8 SCENARIOS, MULTI-FORMAT EXPORT, SOLO/DUET & SMOOTHNESS STRESS TESTS PASSED.');
