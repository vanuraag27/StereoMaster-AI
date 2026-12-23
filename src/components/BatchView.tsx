import React, { useRef, useState } from 'react';
import {
  Download,
  FolderPlus,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AudioAnalysis,
  BatchQueueItem,
  ConversionMode,
  ExportConfig,
  HistoryProjectEntry,
  OutputFormat,
  ProcessingProfile,
  SampleRateOption,
} from '../types/audio';
import { MODE_DESCRIPTIONS } from '../types/audio';
import { downloadAudioExport, fetchJson, uploadAudioFileWithChunking } from '../utils/api';

interface BatchViewProps {
  queue: BatchQueueItem[];
  studioProfile: ProcessingProfile;
  defaultExportConfig: ExportConfig;
  onUpdateQueue: React.Dispatch<React.SetStateAction<BatchQueueItem[]>>;
  onLogHistory: (entry: HistoryProjectEntry) => void;
}

const FORMAT_OPTIONS: Array<{ value: OutputFormat; label: string }> = [
  { value: 'wav_24', label: 'WAV 24-bit' },
  { value: 'wav_16', label: 'WAV 16-bit' },
  { value: 'wav_32f', label: 'WAV 32-bit Float' },
  { value: 'flac', label: 'FLAC Lossless' },
  { value: 'mp3_320', label: 'MP3 320 kbps' },
  { value: 'mp3_256', label: 'MP3 256 kbps' },
  { value: 'mp3_192', label: 'MP3 192 kbps' },
  { value: 'mp3_128', label: 'MP3 128 kbps' },
  { value: 'm4a', label: 'M4A (AAC 256k)' },
  { value: 'aac', label: 'AAC (ADTS 256k)' },
];

const RATE_OPTIONS: SampleRateOption[] = [44100, 48000, 88200, 96000];

export const BatchView: React.FC<BatchViewProps> = ({
  queue,
  studioProfile,
  defaultExportConfig,
  onUpdateQueue,
  onLogHistory,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const pauseFlagRef = useRef(false);
  const cancelledIdsRef = useRef<Set<string>>(new Set());

  const [batchFormat, setBatchFormat] = useState<OutputFormat>(defaultExportConfig.format);
  const [batchSampleRate, setBatchSampleRate] = useState<SampleRateOption>(
    defaultExportConfig.sampleRate
  );
  const [batchSuffix, setBatchSuffix] = useState(defaultExportConfig.fileNameSuffix || '_StereoMaster');

  const addFiles = (files: File[]) => {
    const newItems: BatchQueueItem[] = files.map((file) => ({
      id: `batch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      file,
      fileName: file.name,
      fileSize: file.size,
      status: 'queued',
      progress: 0,
      profile: { ...studioProfile },
      useCustomProfile: false,
      exportConfig: {
        format: batchFormat,
        sampleRate: batchSampleRate,
        outputFolderLabel: defaultExportConfig.outputFolderLabel,
        fileNameSuffix: batchSuffix,
      },
    }));
    onUpdateQueue((prev) => [...prev, ...newItems]);
  };

  const applyGlobalExportSettings = () => {
    onUpdateQueue((prev) =>
      prev.map((item) =>
        item.status === 'queued' || item.status === 'paused'
          ? {
              ...item,
              exportConfig: {
                ...item.exportConfig,
                format: batchFormat,
                sampleRate: batchSampleRate,
                fileNameSuffix: batchSuffix,
              },
            }
          : item
      )
    );
  };

  const updateItemMode = (id: string, mode: ConversionMode) => {
    const defaults = MODE_DESCRIPTIONS[mode].defaults;
    onUpdateQueue((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              useCustomProfile: true,
              profile: { ...item.profile, ...defaults, mode },
            }
          : item
      )
    );
  };

  const cancelItem = (id: string) => {
    cancelledIdsRef.current.add(id);
    onUpdateQueue((prev) =>
      prev.map((item) =>
        item.id === id && item.status !== 'completed'
          ? { ...item, status: 'cancelled', progress: 0 }
          : item
      )
    );
  };

  const removeItem = (id: string) => {
    cancelledIdsRef.current.add(id);
    onUpdateQueue((prev) => prev.filter((item) => item.id !== id));
  };

  const processSingleItem = async (item: BatchQueueItem) => {
    if (cancelledIdsRef.current.has(item.id)) return;

    let fileId = item.fileId;
    let analysis = item.analysis;

    // 1. Upload & Analyze if needed (supports chunking for large files)
    if (!fileId && item.file) {
      onUpdateQueue((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, status: 'analyzing', progress: 10 } : q))
      );

      analysis = await uploadAudioFileWithChunking(item.file, (pct) => {
        onUpdateQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, progress: Math.max(10, Math.round(pct * 0.28)) } : q))
        );
      });
      fileId = analysis.fileId;
      onUpdateQueue((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, fileId, analysis, progress: 28 } : q))
      );
    }

    if (cancelledIdsRef.current.has(item.id) || !fileId) return;

    // 2. Start Export Job
    onUpdateQueue((prev) =>
      prev.map((q) => (q.id === item.id ? { ...q, status: 'processing', progress: 35 } : q))
    );

    const activeProfile = item.useCustomProfile ? item.profile : studioProfile;
    const exportCfg: ExportConfig = {
      format: item.exportConfig.format || batchFormat,
      sampleRate: item.exportConfig.sampleRate || batchSampleRate,
      outputFolderLabel: defaultExportConfig.outputFolderLabel,
      fileNameSuffix: item.exportConfig.fileNameSuffix || batchSuffix,
    };

    const expData = await fetchJson<{ jobId: string }>('/api/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId,
        profile: activeProfile,
        exportConfig: exportCfg,
      }),
    });

    const jobId = expData.jobId;

    // 3. Poll job status
    let pollCount = 0;
    while (!cancelledIdsRef.current.has(item.id)) {
      const delayMs = pollCount < 10 ? 1300 : 1700;
      pollCount++;
      await new Promise((r) => setTimeout(r, delayMs));
      const stData = await fetchJson<{
        status: string;
        progress: number;
        downloadUrl?: string;
        outputFileName?: string;
        error?: string;
      }>(`/api/export/status/${jobId}`);

      if (stData.status === 'completed') {
        onUpdateQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: 'completed',
                  progress: 100,
                  downloadUrl: stData.downloadUrl,
                  outputFileName: stData.outputFileName,
                }
              : q
          )
        );
        if (analysis) {
          onLogHistory({
            id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            fileName: stData.outputFileName || item.fileName,
            mode: activeProfile.mode,
            outputFormat: exportCfg.format,
            sampleRate: exportCfg.sampleRate,
            channelsBefore: analysis.channelClassification,
            lufsTarget: activeProfile.outputLoudness,
            processedAt: new Date().toISOString(),
            duration: analysis.duration,
          });
        }
        return;
      }

      if (stData.status === 'error') {
        throw new Error(stData.error || 'Export failed');
      }

      const scaledPct = Math.min(98, 35 + Math.round((stData.progress || 0) * 0.65));
      onUpdateQueue((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, progress: scaledPct } : q))
      );
    }
  };

  const runQueue = async () => {
    if (isRunning) return;
    pauseFlagRef.current = false;
    setIsRunning(true);

    // Clear paused statuses back to queued
    onUpdateQueue((prev) =>
      prev.map((item) => (item.status === 'paused' ? { ...item, status: 'queued' } : item))
    );

    const snapshot = [...queue];
    for (const item of snapshot) {
      if (pauseFlagRef.current) {
        onUpdateQueue((prev) =>
          prev.map((q) => (q.status === 'queued' ? { ...q, status: 'paused' } : q))
        );
        break;
      }
      if (item.status === 'completed' || item.status === 'cancelled') continue;
      if (cancelledIdsRef.current.has(item.id)) continue;

      try {
        await processSingleItem(item);
      } catch (err) {
        onUpdateQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? { ...q, status: 'error', error: (err as Error).message }
              : q
          )
        );
      }
    }

    setIsRunning(false);
  };

  const pauseQueue = () => {
    pauseFlagRef.current = true;
  };

  const completedCount = queue.filter((q) => q.status === 'completed').length;

  return (
    <div className="space-y-6">
      {/* Batch Controls Header */}
      <section className="studio-card relative overflow-hidden rounded-xl border border-line bg-surface p-5 pt-6 space-y-5">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-sky-500 via-indigo-500 to-amber-500" />
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-ink">
              Batch Mono-to-Stereo Processing Queue
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              Queue multiple audio files with shared or per-track spatial profiles, automatic output naming, and resumable job control.
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".mp3,.wav,.flac,.aac,.m4a,.ogg,.wma,.aiff,.aif,.opus,audio/*"
              className="hidden"
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                if (files.length > 0) addFiles(files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/15 text-sky-800 dark:text-sky-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FolderPlus className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              Add Files to Queue
            </button>

            {!isRunning ? (
              <button
                type="button"
                disabled={queue.length === 0}
                onClick={runQueue}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-semibold text-xs transition-all disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-4 h-4" />
                {queue.some((q) => q.status === 'paused') ? 'Resume Batch' : 'Start Batch Processing'}
              </button>
            ) : (
              <button
                type="button"
                onClick={pauseQueue}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-white font-semibold text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Pause className="w-4 h-4" />
                Pause After Current
              </button>
            )}
          </div>
        </div>

        {/* Batch Format & Naming Row */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 pt-4 border-t border-line text-xs">
          <div>
            <label className="block text-ink-muted mb-1.5">Default Output Format</label>
            <select
              value={batchFormat}
              onChange={(e) => setBatchFormat(e.target.value as OutputFormat)}
              className="w-full rounded-lg border border-line-strong bg-well px-3 py-2 text-ink font-mono focus:outline-none focus:border-amber-500"
            >
              {FORMAT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-ink-muted mb-1.5">Sample Rate</label>
            <select
              value={batchSampleRate}
              onChange={(e) => setBatchSampleRate(Number(e.target.value) as SampleRateOption)}
              className="w-full rounded-lg border border-line-strong bg-well px-3 py-2 text-ink font-mono focus:outline-none focus:border-amber-500"
            >
              {RATE_OPTIONS.map((sr) => (
                <option key={sr} value={sr}>
                  {(sr / 1000).toFixed(1)} kHz
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-ink-muted mb-1.5">Output Naming Suffix</label>
            <input
              type="text"
              value={batchSuffix}
              onChange={(e) => setBatchSuffix(e.target.value)}
              className="w-full rounded-lg border border-line-strong bg-well px-3 py-2 text-ink font-mono focus:outline-none focus:border-amber-500"
            />
          </div>
          <div className="flex items-end gap-2">
            <button
              type="button"
              onClick={applyGlobalExportSettings}
              className="w-full px-3 py-2 rounded-lg border border-line-strong bg-well hover:border-amber-500/70 text-ink font-medium transition-colors cursor-pointer"
            >
              Apply to Queued Items
            </button>
          </div>
        </div>
      </section>

      {/* Queue Table */}
      <section className="studio-card rounded-xl border border-line bg-surface overflow-hidden">
        <div className="px-4 py-3 border-b border-line bg-well/50 flex items-center justify-between text-xs">
          <span className="font-mono text-ink-muted tabular-nums">
            {queue.length} queued · {completedCount} completed
          </span>
          {queue.length > 0 && (
            <button
              type="button"
              onClick={() => onUpdateQueue((prev) => prev.filter((q) => q.status !== 'completed' && q.status !== 'cancelled'))}
              className="text-ink-muted hover:text-ink transition-colors cursor-pointer"
            >
              Clear Finished
            </button>
          )}
        </div>

        {queue.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-ink-2">Batch Queue is Empty</p>
            <p className="text-xs text-ink-muted">
              Click "Add Files to Queue" or drag multiple audio files on the Dashboard to batch process them.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-line text-ink-muted font-mono bg-well/40">
                  <th className="py-2.5 px-4 font-medium">Track</th>
                  <th className="py-2.5 px-4 font-medium">Spatial Profile</th>
                  <th className="py-2.5 px-4 font-medium">Format</th>
                  <th className="py-2.5 px-4 font-medium">Status & Progress</th>
                  <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {queue.map((item) => (
                  <tr key={item.id} className="hover:bg-well/50 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-medium text-ink truncate max-w-xs">
                        {item.fileName}
                      </div>
                      <div className="text-[11px] font-mono text-ink-soft tabular-nums">
                        {(item.fileSize / (1024 * 1024)).toFixed(2)} MB
                        {item.analysis ? ` · ${item.analysis.channelClassification}` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <select
                        disabled={item.status === 'processing' || item.status === 'completed'}
                        value={item.useCustomProfile ? item.profile.mode : studioProfile.mode}
                        onChange={(e) => updateItemMode(item.id, e.target.value as ConversionMode)}
                        className="rounded border border-line-strong bg-well px-2.5 py-1 text-ink text-xs focus:outline-none focus:border-amber-500"
                      >
                        {(Object.keys(MODE_DESCRIPTIONS) as ConversionMode[]).map((m) => (
                          <option key={m} value={m}>
                            {MODE_DESCRIPTIONS[m].name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 px-4 font-mono text-ink-2">
                      {item.exportConfig.format.toUpperCase()} · {(item.exportConfig.sampleRate / 1000).toFixed(1)} kHz
                    </td>
                    <td className="py-3 px-4 min-w-[200px]">
                      <div className="flex items-center justify-between text-[11px] font-mono mb-1">
                        <span
                          className={
                            item.status === 'completed'
                              ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                              : item.status === 'error' || item.status === 'cancelled'
                              ? 'text-rose-700 dark:text-rose-400 font-semibold'
                              : item.status === 'processing' || item.status === 'analyzing'
                              ? 'text-amber-700 dark:text-amber-400 font-semibold'
                              : 'text-ink-muted'
                          }
                        >
                          {item.status.toUpperCase()}
                        </span>
                        <span className="text-ink-muted tabular-nums">{item.progress}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-inset overflow-hidden border border-line">
                        <div
                          className={`h-full transition-[width] duration-200 ${
                            item.status === 'completed'
                              ? 'bg-emerald-500'
                              : item.status === 'error'
                              ? 'bg-rose-500'
                              : 'bg-gradient-to-r from-amber-500 to-orange-500'
                          }`}
                          style={{ width: `${item.progress}%` }}
                        />
                      </div>
                      {item.error && (
                        <div className="text-[11px] text-rose-700 dark:text-rose-400 mt-1">{item.error}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-2">
                        {item.status === 'completed' && item.downloadUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              void downloadAudioExport(
                                item.downloadUrl!,
                                item.outputFileName || 'StereoMaster_Output.mp3'
                              ).catch((err) => {
                                onUpdateQueue((prev) =>
                                  prev.map((q) =>
                                    q.id === item.id ? { ...q, error: (err as Error).message } : q
                                  )
                                );
                              });
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-500/25 font-medium whitespace-nowrap cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download
                          </button>
                        )}
                        {(item.status === 'cancelled' || item.status === 'error') && (
                          <button
                            type="button"
                            onClick={() => {
                              cancelledIdsRef.current.delete(item.id);
                              onUpdateQueue((prev) =>
                                prev.map((q) =>
                                  q.id === item.id
                                    ? { ...q, status: 'queued', progress: 0, error: undefined }
                                    : q
                                )
                              );
                            }}
                            title="Re-queue"
                            className="p-1.5 text-ink-muted hover:text-amber-600 dark:hover:text-amber-400 cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {(item.status === 'queued' || item.status === 'processing' || item.status === 'analyzing') && (
                          <button
                            type="button"
                            onClick={() => cancelItem(item.id)}
                            title="Cancel job"
                            className="p-1.5 text-ink-muted hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => removeItem(item.id)}
                          title="Remove from queue"
                          className="p-1.5 text-ink-soft hover:text-ink cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
