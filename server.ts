import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import {
  EXPORTS_DIR,
  PREVIEWS_DIR,
  SAMPLES_DIR,
  SAMPLE_CATALOG,
  UPLOADS_DIR,
  analyzeAudioFile,
  assertSafeId,
  ensureSampleFiles,
  getFormatCodecArgs,
  processAudioExport,
  resolveInside,
} from './server/audioEngine.ts';
import {
  STEMS_DIR,
  VALID_STEM_IDS,
  getAvailableAiModels,
  mixStemsAndExport,
  separateAudioStems,
  updateVocalRoutingSplit,
  validateMixQuality,
} from './server/stemEngine.ts';
import { generateAiMasteringAdvice } from './server/geminiAdvisor.ts';
import type { AudioAnalysis, ExportConfig, ProcessingProfile, StemChannel } from './src/types/audio.ts';

const PORT =
  process.env.NODE_ENV === 'production' && (process.env.RENDER === 'true' || !process.env.K_SERVICE)
    ? Number(process.env.PORT) || 3000
    : 3000;
const ALLOWED_EXTS = new Set([
  '.mp3',
  '.wav',
  '.flac',
  '.aac',
  '.m4a',
  '.ogg',
  '.wma',
  '.aiff',
  '.aif',
  '.opus',
]);

interface PendingChunkUpload {
  uploadId: string;
  filePath: string;
  originalName: string;
}

const pendingChunkUploads = new Map<string, PendingChunkUpload>();

interface StoredAudioRecord {
  fileId: string;
  filePath: string;
  analysis: AudioAnalysis;
}

interface ExportJobRecord {
  jobId: string;
  fileId: string;
  status: 'processing' | 'completed' | 'error';
  progress: number;
  outputPath?: string;
  outputFileName?: string;
  error?: string;
}

const audioRegistry = new Map<string, StoredAudioRecord>();
const exportJobs = new Map<string, ExportJobRecord>();
const inFlightSeparations = new Map<string, Promise<Awaited<ReturnType<typeof separateAudioStems>>>>();
let separationQueueTail: Promise<unknown> = Promise.resolve();

function enqueueSeparation<T>(key: string, forceRegenerate: boolean, task: () => Promise<T>): Promise<T> {
  if (!forceRegenerate) {
    const existing = inFlightSeparations.get(key) as Promise<T> | undefined;
    if (existing) return existing;
  }
  const run = separationQueueTail.then(task, task);
  separationQueueTail = run.then(
    () => undefined,
    () => undefined
  );
  inFlightSeparations.set(key, run as Promise<Awaited<ReturnType<typeof separateAudioStems>>>);
  run.finally(() => {
    if (inFlightSeparations.get(key) === run) {
      inFlightSeparations.delete(key);
    }
  });
  return run;
}

function saveExportJobMeta(job: ExportJobRecord): void {
  try {
    const metaPath = resolveInside(EXPORTS_DIR, `${job.jobId}.json`);
    fs.writeFileSync(metaPath, JSON.stringify(job));
  } catch {
    // ignore disk metadata write failure
  }
}

function loadExportJob(jobId: string): ExportJobRecord | undefined {
  const mem = exportJobs.get(jobId);
  if (mem) return mem;
  try {
    const metaPath = resolveInside(EXPORTS_DIR, `${jobId}.json`);
    if (fs.existsSync(metaPath)) {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ExportJobRecord;
      exportJobs.set(jobId, parsed);
      return parsed;
    }
  } catch {
    // ignore corrupt meta
  }
  return undefined;
}

function getExportMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  switch (ext) {
    case '.mp3':
      return 'audio/mpeg';
    case '.wav':
      return 'audio/wav';
    case '.flac':
      return 'audio/flac';
    case '.aac':
      return 'audio/aac';
    case '.m4a':
      return 'audio/mp4';
    default:
      return 'application/octet-stream';
  }
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ALLOWED_EXTS.has(ext) ? ext : '.audio';
    const fileId = `trk_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    cb(null, `${fileId}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 300 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) {
      cb(new Error(`Unsupported format (${ext || 'unknown'}). Supported: MP3, WAV, FLAC, AAC, M4A, OGG, WMA, AIFF, OPUS.`));
      return;
    }
    cb(null, true);
  },
});

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '5mb' }));

  // Generate sample test audio tracks in the background at startup
  ensureSampleFiles().catch((err) => {
    console.error('Sample audio generation error:', err);
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', engine: 'StereoMaster DSP + FFmpeg 4.4' });
  });

  app.get('/api/samples', async (_req, res) => {
    try {
      await ensureSampleFiles();
      res.json({ samples: SAMPLE_CATALOG });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/samples/:sampleId/load', async (req, res) => {
    try {
      await ensureSampleFiles();
      const sampleId = assertSafeId(req.params.sampleId);
      const sample = SAMPLE_CATALOG.find((s) => s.id === sampleId);
      if (!sample) {
        res.status(404).json({ error: 'Sample track not found.' });
        return;
      }
      const samplePath = resolveInside(SAMPLES_DIR, sample.fileName);
      if (!fs.existsSync(samplePath)) {
        res.status(404).json({ error: 'Sample file missing on disk.' });
        return;
      }

      const existing = audioRegistry.get(sampleId);
      if (existing) {
        res.json({ analysis: existing.analysis });
        return;
      }

      const stat = fs.statSync(samplePath);
      const analysis = await analyzeAudioFile(samplePath, sampleId, sample.fileName, stat.size, true);
      audioRegistry.set(sampleId, { fileId: sampleId, filePath: samplePath, analysis });
      res.json({ analysis });
    } catch (err) {
      console.error('Sample load failed:', err);
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/upload', (req, res) => {
    upload.single('audio')(req, res, async (uploadErr) => {
      if (uploadErr) {
        res.status(400).json({ error: uploadErr.message || 'Upload failed' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'No audio file provided.' });
        return;
      }
      const filePath = req.file.path;
      const baseId = path.basename(req.file.filename, path.extname(req.file.filename));
      try {
        const fileId = assertSafeId(baseId);
        const analysis = await analyzeAudioFile(
          filePath,
          fileId,
          req.file.originalname,
          req.file.size,
          false
        );
        audioRegistry.set(fileId, { fileId, filePath, analysis });
        res.json({ analysis });
      } catch (err) {
        fs.unlink(filePath, () => {});
        console.error('Audio analysis error:', err);
        res.status(422).json({
          error: `Could not decode or analyze audio file: ${(err as Error).message}`,
        });
      }
    });
  });

  app.post('/api/upload/init', (req, res) => {
    try {
      const { fileName } = req.body as { fileName?: string };
      if (!fileName) {
        res.status(400).json({ error: 'Missing fileName.' });
        return;
      }
      const ext = path.extname(fileName).toLowerCase();
      if (!ALLOWED_EXTS.has(ext)) {
        res.status(400).json({
          error: `Unsupported format (${ext || 'unknown'}). Supported: MP3, WAV, FLAC, AAC, M4A, OGG, WMA, AIFF, OPUS.`,
        });
        return;
      }
      const uploadId = `trk_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const filePath = resolveInside(UPLOADS_DIR, `${uploadId}${ext}`);
      fs.writeFileSync(filePath, Buffer.alloc(0));
      pendingChunkUploads.set(uploadId, { uploadId, filePath, originalName: fileName });
      res.json({ uploadId });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/upload/chunk',
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    (req, res) => {
      try {
        const uploadId = assertSafeId(String(req.query.uploadId || ''));
        const pending = pendingChunkUploads.get(uploadId);
        if (!pending) {
          res.status(404).json({ error: 'Chunk upload session not found.' });
          return;
        }
        if (!Buffer.isBuffer(req.body)) {
          res.status(400).json({ error: 'Expected binary chunk payload.' });
          return;
        }
        fs.appendFileSync(pending.filePath, req.body);
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.post('/api/upload/complete', async (req, res) => {
    const { uploadId: rawId, fileName, fileSize } = req.body as {
      uploadId?: string;
      fileName?: string;
      fileSize?: number;
    };
    let pending: PendingChunkUpload | undefined;
    try {
      const uploadId = assertSafeId(String(rawId || ''));
      pending = pendingChunkUploads.get(uploadId);
      if (!pending || !fs.existsSync(pending.filePath)) {
        res.status(404).json({ error: 'Upload session missing or expired.' });
        return;
      }
      const stat = fs.statSync(pending.filePath);
      const analysis = await analyzeAudioFile(
        pending.filePath,
        uploadId,
        fileName || pending.originalName,
        fileSize || stat.size,
        false
      );
      audioRegistry.set(uploadId, { fileId: uploadId, filePath: pending.filePath, analysis });
      pendingChunkUploads.delete(uploadId);
      res.json({ analysis });
    } catch (err) {
      if (pending) {
        fs.unlink(pending.filePath, () => {});
        pendingChunkUploads.delete(pending.uploadId);
      }
      res.status(422).json({
        error: `Could not decode or analyze audio file: ${(err as Error).message}`,
      });
    }
  });

  app.get('/api/audio/:fileId/preview', async (req, res) => {
    try {
      const fileId = assertSafeId(req.params.fileId);
      const mp3Path = resolveInside(PREVIEWS_DIR, `${fileId}.mp3`);
      const wavPath = resolveInside(PREVIEWS_DIR, `${fileId}.wav`);
      const previewPath = fs.existsSync(mp3Path) ? mp3Path : fs.existsSync(wavPath) ? wavPath : null;

      if (!previewPath) {
        res.status(404).json({ error: 'Preview stream not found.' });
        return;
      }

      const stat = fs.statSync(previewPath);
      const total = stat.size;
      const contentType = previewPath.endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav';
      const range = req.headers.range;

      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', contentType);

      if (range) {
        const match = range.match(/bytes=(\d+)-(\d*)/);
        if (!match) {
          res.status(416).end();
          return;
        }
        const start = Number.parseInt(match[1], 10);
        const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : Math.min(total - 1, start + 15 * 1024 * 1024 - 1);
        if (start >= total || start > end) {
          res.status(416).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(previewPath, { start, end }).pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(total));
      fs.createReadStream(previewPath).pipe(res);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/ai-advisor', async (req, res) => {
    try {
      const { fileId, userGoal } = req.body as { fileId?: string; userGoal?: string };
      if (!fileId) {
        res.status(400).json({ error: 'Missing fileId.' });
        return;
      }
      const safeId = assertSafeId(fileId);
      const record = audioRegistry.get(safeId);
      if (!record) {
        res.status(404).json({ error: 'Analyzed audio record not found. Please reload the track.' });
        return;
      }
      const advice = await generateAiMasteringAdvice(record.analysis, userGoal);
      res.json({ advice });
    } catch (err) {
      const message = (err as Error).message || 'AI Advisor failed';
      const status = message.includes('GEMINI_API_KEY') ? 503 : 500;
      res.status(status).json({ error: message });
    }
  });

  app.get('/api/models', async (_req, res) => {
    try {
      const data = await getAvailableAiModels();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/stems/:fileId/separate', async (req, res) => {
    try {
      const fileId = assertSafeId(req.params.fileId);
      const { modelId, centerBlendOverlaps, forceRegenerate } = (req.body || {}) as {
        modelId?: string;
        centerBlendOverlaps?: boolean;
        forceRegenerate?: boolean;
      };
      const record = audioRegistry.get(fileId);
      if (!record || !fs.existsSync(record.filePath)) {
        res.status(404).json({ error: 'Audio track not found. Please reload the file.' });
        return;
      }
      const resolvedModel = typeof modelId === 'string' && modelId ? modelId : 'hybrid_spectral_dsp';
      const resolvedBlend = centerBlendOverlaps !== false;
      const force = forceRegenerate === true;
      const sepKey = `${fileId}:${resolvedModel}:${resolvedBlend ? 1 : 0}`;
      const separated = await enqueueSeparation(sepKey, force, () =>
        separateAudioStems({
          inputPath: record.filePath,
          fileId,
          sourceRmsDb: record.analysis.rmsDb,
          modelId: resolvedModel,
          centerBlendOverlaps: resolvedBlend,
          forceRegenerate: force,
        })
      );
      res.json(separated);
    } catch (err) {
      console.error('Stem separation error:', err);
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/stems/:fileId/vocal-routing', async (req, res) => {
    try {
      const fileId = assertSafeId(req.params.fileId);
      const body = (req.body || {}) as {
        centerBlendOverlaps?: unknown;
        forceRegenerate?: unknown;
        rescanAudio?: unknown;
      };
      if (
        body.centerBlendOverlaps !== undefined &&
        typeof body.centerBlendOverlaps !== 'boolean'
      ) {
        res.status(400).json({ error: 'centerBlendOverlaps must be a boolean.' });
        return;
      }
      if (body.rescanAudio !== undefined && typeof body.rescanAudio !== 'boolean') {
        res.status(400).json({ error: 'rescanAudio must be a boolean.' });
        return;
      }
      const record = audioRegistry.get(fileId);
      const updated = await updateVocalRoutingSplit({
        fileId,
        sourceRmsDb: record?.analysis.rmsDb ?? -18,
        centerBlendOverlaps: body.centerBlendOverlaps !== false,
        forceRegenerate: body.forceRegenerate === true,
        rescanAudio: body.rescanAudio === true,
      });
      res.json(updated);
    } catch (err) {
      const msg = (err as Error).message || 'Failed to update vocal routing.';
      const status = msg.includes('not found') ? 404 : msg.includes('Invalid') ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.get('/api/stems/:fileId/:stemId', (req, res) => {
    try {
      const fileId = assertSafeId(req.params.fileId);
      const stemId = assertSafeId(req.params.stemId);
      if (!VALID_STEM_IDS.has(stemId)) {
        res.status(400).json({ error: 'Invalid stem identifier.' });
        return;
      }
      const trackDir = path.resolve(STEMS_DIR, fileId);
      if (!trackDir.startsWith(STEMS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid stem directory' });
        return;
      }
      const mp3Path = resolveInside(trackDir, `${stemId}.mp3`);
      const wavPath = resolveInside(trackDir, `${stemId}.wav`);
      const filePath = fs.existsSync(mp3Path) ? mp3Path : fs.existsSync(wavPath) ? wavPath : null;
      if (!filePath) {
        res.status(404).json({ error: 'Stem file not found.' });
        return;
      }
      const stat = fs.statSync(filePath);
      res.setHeader('Content-Type', filePath.endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Accept-Ranges', 'bytes');
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/stems/:fileId/:stemId/replace', (req, res) => {
    upload.single('stemAudio')(req, res, async (err) => {
      if (err || !req.file) {
        res.status(400).json({ error: err?.message || 'No replacement stem file uploaded.' });
        return;
      }
      const uploadedPath = req.file.path;
      try {
        const fileId = assertSafeId(req.params.fileId);
        const stemId = assertSafeId(req.params.stemId);
        if (!VALID_STEM_IDS.has(stemId)) {
          res.status(400).json({ error: 'Invalid stem identifier.' });
          return;
        }
        const trackDir = path.resolve(STEMS_DIR, fileId);
        if (!trackDir.startsWith(STEMS_DIR + path.sep)) {
          throw new Error('Invalid stem directory');
        }
        fs.mkdirSync(trackDir, { recursive: true });
        const wavDest = resolveInside(trackDir, `${stemId}.wav`);
        const mp3Dest = resolveInside(trackDir, `${stemId}.mp3`);

        const { execFile } = await import('child_process');
        const { promisify } = await import('util');
        const execFileAsync = promisify(execFile);

        await execFileAsync(
          'ffmpeg',
          ['-y', '-i', uploadedPath, '-vn', '-ac', '1', '-c:a', 'pcm_s16le', '-ar', '44100', wavDest],
          { timeout: 60000 }
        );
        await execFileAsync(
          'ffmpeg',
          ['-y', '-i', wavDest, '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3', mp3Dest],
          { timeout: 60000 }
        );
        if (stemId === 'vocals') {
          for (const f of ['song_plan.json', 'vocal_routing_meta.json', 'vocalist_1.wav', 'vocalist_1.mp3', 'vocalist_2.wav', 'vocalist_2.mp3']) {
            const p = resolveInside(trackDir, f);
            if (fs.existsSync(p)) fs.unlinkSync(p);
          }
        }
        res.json({ ok: true, stemId, audioUrl: `/api/stems/${fileId}/${stemId}?t=${Date.now()}` });
      } catch (convErr) {
        res.status(422).json({ error: (convErr as Error).message });
      } finally {
        fs.unlink(uploadedPath, () => {});
      }
    });
  });

  app.post('/api/validate-quality', async (req, res) => {
    try {
      const { fileId, stems, profile, exportConfig } = req.body as {
        fileId?: string;
        stems?: StemChannel[];
        profile?: ProcessingProfile;
        exportConfig?: ExportConfig;
      };
      if (!fileId || !stems || !profile || !exportConfig) {
        res.status(400).json({ error: 'Missing fileId, stems, profile, or exportConfig.' });
        return;
      }
      const safeId = assertSafeId(fileId);
      const record = audioRegistry.get(safeId);
      if (!record || !fs.existsSync(record.filePath)) {
        res.status(404).json({ error: 'Source audio not found.' });
        return;
      }
      const report = await validateMixQuality({
        fileId: safeId,
        inputPath: record.filePath,
        stems,
        profile,
        exportConfig,
        sourceDuration: record.analysis.duration,
        sourceSampleRate: record.analysis.sampleRate,
      });
      res.json({ report });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/export', async (req, res) => {
    try {
      const { fileId, profile, exportConfig, stems } = req.body as {
        fileId?: string;
        profile?: ProcessingProfile;
        exportConfig?: ExportConfig;
        stems?: StemChannel[];
      };

      if (!fileId || !profile || !exportConfig) {
        res.status(400).json({ error: 'Missing fileId, profile, or exportConfig.' });
        return;
      }

      const safeId = assertSafeId(fileId);
      const record = audioRegistry.get(safeId);
      if (!record || !fs.existsSync(record.filePath)) {
        res.status(404).json({ error: 'Source audio not found on server. Please re-load the file.' });
        return;
      }

      const jobId = `job_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const { ext } = getFormatCodecArgs(exportConfig.format);
      const cleanBaseName = path
        .basename(record.analysis.fileName, path.extname(record.analysis.fileName))
        .replace(/[^a-zA-Z0-9._-]/g, '_');
      const targetSuffix =
        exportConfig.exportTarget === 'left_only'
          ? '_LeftChannel'
          : exportConfig.exportTarget === 'right_only'
          ? '_RightChannel'
          : exportConfig.exportTarget === 'stem' && exportConfig.targetStemId
          ? `_Stem_${exportConfig.targetStemId}`
          : exportConfig.fileNameSuffix || '_StereoMaster';
      const suffix = targetSuffix.replace(/[^a-zA-Z0-9._-]/g, '_');
      const outputFileName = `${cleanBaseName}${suffix}.${ext}`;
      const diskFileName = `${jobId}.${ext}`;
      const outputPath = resolveInside(EXPORTS_DIR, diskFileName);

      const job: ExportJobRecord = {
        jobId,
        fileId: safeId,
        status: 'processing',
        progress: 1,
        outputPath,
        outputFileName,
      };
      exportJobs.set(jobId, job);
      saveExportJobMeta(job);

      res.json({ jobId, outputFileName });

      const isDualMono = record.analysis.channelClassification === 'Dual-Mono (Identical L/R)';
      const useStemMix =
        Array.isArray(stems) &&
        stems.length > 0 &&
        fs.existsSync(path.resolve(STEMS_DIR, safeId, 'vocals.wav'));

      const runExportPromise = useStemMix
        ? mixStemsAndExport({
            fileId: safeId,
            inputPath: record.filePath,
            outputPath,
            stems: stems!,
            profile,
            exportConfig,
            sourceDuration: record.analysis.duration,
            sourceSampleRate: record.analysis.sampleRate,
            onProgress: (pct) => {
              const current = exportJobs.get(jobId);
              if (current) current.progress = pct;
            },
          })
        : processAudioExport({
            inputPath: record.filePath,
            outputPath,
            profile,
            exportConfig,
            sourceDuration: record.analysis.duration,
            sourceSampleRate: record.analysis.sampleRate,
            sourceChannels: record.analysis.channels,
            isDualMono,
            onProgress: (pct) => {
              const current = exportJobs.get(jobId);
              if (current) current.progress = pct;
            },
          });

      runExportPromise
        .then(() => {
          const current = exportJobs.get(jobId);
          if (current) {
            current.status = 'completed';
            current.progress = 100;
            saveExportJobMeta(current);
          }
        })
        .catch((err) => {
          console.error('Export job error:', err);
          const current = exportJobs.get(jobId);
          if (current) {
            current.status = 'error';
            current.error = (err as Error).message;
            saveExportJobMeta(current);
          }
        });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/export/status/:jobId', (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId);
      const job = loadExportJob(jobId);
      if (!job) {
        res.status(404).json({ error: 'Export job not found.' });
        return;
      }
      res.json({
        jobId: job.jobId,
        status: job.status,
        progress: job.progress,
        outputFileName: job.outputFileName,
        downloadUrl: job.status === 'completed' ? `/api/export/download/${job.jobId}` : undefined,
        error: job.error,
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/export/download/:jobId', (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId);
      const job = loadExportJob(jobId);
      if (!job || job.status !== 'completed' || !job.outputPath || !fs.existsSync(job.outputPath)) {
        res.status(404).json({ error: 'Processed export file not ready or missing.' });
        return;
      }
      const stat = fs.statSync(job.outputPath);
      const total = stat.size;
      const downloadName = job.outputFileName || 'StereoMaster_Output.mp3';
      const contentType = getExportMimeType(downloadName);
      const range = req.headers.range;

      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', contentType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${downloadName.replace(/"/g, '')}"`
      );

      if (range) {
        const match = range.match(/bytes=(\d+)-(\d*)/);
        if (!match) {
          res.status(416).end();
          return;
        }
        const start = Number.parseInt(match[1], 10);
        const end = match[2]
          ? Math.min(total - 1, Number.parseInt(match[2], 10))
          : Math.min(total - 1, start + 15 * 1024 * 1024 - 1);
        if (start >= total || start > end) {
          res.status(416).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(job.outputPath, { start, end }).pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(total));
      fs.createReadStream(job.outputPath).pipe(res);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Ensure unknown /api/* routes always return JSON (never fall through to HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global JSON error handler for /api/* routes
  app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api')) {
      res.status(500).json({ error: err.message || 'Internal server error' });
      return;
    }
    next(err);
  });

  const httpServer = http.createServer(app);

  // Vite dev middleware or static dist serving
  if (process.env.NODE_ENV !== 'production') {
    const hmrDisabled =
      process.env.DISABLE_HMR === 'true' ||
      Boolean(process.env.K_SERVICE) ||
      Boolean(process.env.APP_URL);
    if (hmrDisabled) {
      process.env.DISABLE_HMR = 'true';
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: hmrDisabled
        ? { middlewareMode: true, hmr: false, ws: false, watch: null }
        : { middlewareMode: true, ws: { server: httpServer } },
      plugins: hmrDisabled
        ? [
            {
              name: 'disable-vite-client-ws',
              transform(code, id) {
                if (id.includes('vite/dist/client/client.mjs') || id === '/@vite/client') {
                  return code
                    .replace('console.debug("[vite] connecting...");', '')
                    .replace('transport.connect(createHMRHandler(handleMessage));', 'void 0;');
                }
                return null;
              },
            },
          ]
        : [],
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`AI Stereo Studio server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
