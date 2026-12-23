import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileAudio,
  HardDrive,
  Save,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type {
  AudioAnalysis,
  ExportConfig,
  ExportTargetType,
  HistoryProjectEntry,
  OutputFormat,
  ProcessingProfile,
  QualityValidationReport,
  SampleRateOption,
  StemChannel,
  StemId,
} from '../types/audio';
import { MODE_DESCRIPTIONS } from '../types/audio';
import { downloadAudioExport, fetchJson } from '../utils/api';

interface ExportViewProps {
  analysis: AudioAnalysis | null;
  profile: ProcessingProfile;
  stems: StemChannel[];
  exportConfig: ExportConfig;
  isSeparating?: boolean;
  vocalRoutingLabel?: string;
  onChangeExportConfig: (next: ExportConfig) => void;
  onLogHistory: (entry: HistoryProjectEntry) => void;
  onDownloadProject: () => void;
  onGoToDashboard: () => void;
}

const OUTPUT_FORMATS: Array<{
  value: OutputFormat;
  title: string;
  spec: string;
}> = [
  { value: 'wav_24', title: 'WAV (24-bit PCM)', spec: 'Studio Master · Uncompressed' },
  { value: 'wav_32f', title: 'WAV (32-bit Float)', spec: 'Archival · Headroom Safe' },
  { value: 'wav_16', title: 'WAV (16-bit PCM)', spec: 'CD Standard · Uncompressed' },
  { value: 'flac', title: 'FLAC', spec: 'Lossless Compression' },
  { value: 'mp3_320', title: 'MP3 (320 kbps)', spec: 'Maximum MP3 Fidelity' },
  { value: 'mp3_256', title: 'MP3 (256 kbps)', spec: 'High Quality Distribution' },
  { value: 'mp3_192', title: 'MP3 (192 kbps)', spec: 'Balanced Size / Clarity' },
  { value: 'mp3_128', title: 'MP3 (128 kbps)', spec: 'Compact Spoken Voice' },
  { value: 'm4a', title: 'M4A (AAC 256 kbps)', spec: 'Apple / Mobile Container' },
  { value: 'aac', title: 'AAC (ADTS 256 kbps)', spec: 'Broadcast Stream' },
];

const SAMPLE_RATES: SampleRateOption[] = [44100, 48000, 88200, 96000];

export const ExportView: React.FC<ExportViewProps> = ({
  analysis,
  profile,
  stems,
  exportConfig,
  isSeparating = false,
  vocalRoutingLabel,
  onChangeExportConfig,
  onLogHistory,
  onDownloadProject,
  onGoToDashboard,
}) => {
  const [exportStatus, setExportStatus] = useState<'idle' | 'processing' | 'completed' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [outputFileName, setOutputFileName] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);

  const [validating, setValidating] = useState(false);
  const [validationReport, setValidationReport] = useState<QualityValidationReport | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    setValidationReport(null);
    setValidationError(null);
  }, [analysis?.fileId, exportConfig.exportTarget, exportConfig.targetStemId]);

  const activeTarget: ExportTargetType = exportConfig.exportTarget || 'stereo_mix';
  const activeTargetStem: StemId =
    exportConfig.targetStemId || (stems[0]?.id ?? 'vocals');

  const handleRunQualityCheck = async () => {
    if (!analysis) return;
    setValidating(true);
    setValidationError(null);
    try {
      const data = await fetchJson<{ report: QualityValidationReport }>('/api/validate-quality', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileId: analysis.fileId,
          stems,
          profile,
          exportConfig,
        }),
      });
      setValidationReport(data.report);
    } catch (err) {
      setValidationError((err as Error).message);
    } finally {
      setValidating(false);
    }
  };

  const handleDownload = async () => {
    if (!downloadUrl) return;
    setIsDownloading(true);
    setErrorMsg(null);
    try {
      await downloadAudioExport(downloadUrl, outputFileName || 'AI_Stereo_Studio_Output.mp3');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setIsDownloading(false);
    }
  };

  const handleExport = async () => {
    if (!analysis) return;
    setExportStatus('processing');
    setProgress(5);
    setDownloadUrl(null);
    setErrorMsg(null);

    try {
      const startData = await fetchJson<{ jobId: string }>('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileId: analysis.fileId,
          profile,
          stems,
          exportConfig: {
            ...exportConfig,
            exportTarget: activeTarget,
            targetStemId: activeTarget === 'stem' ? activeTargetStem : undefined,
          },
        }),
      });

      const jobId = startData.jobId;

      let pollCount = 0;
      while (true) {
        const delayMs = pollCount < 10 ? 1200 : 1600;
        pollCount++;
        await new Promise((r) => setTimeout(r, delayMs));
        const stData = await fetchJson<{
          status: string;
          progress?: number;
          downloadUrl?: string;
          outputFileName?: string;
          error?: string;
        }>(`/api/export/status/${jobId}`);
        setProgress(stData.progress ?? 50);

        if (stData.status === 'completed') {
          setExportStatus('completed');
          setProgress(100);
          setDownloadUrl(stData.downloadUrl ?? null);
          setOutputFileName(stData.outputFileName ?? null);

          onLogHistory({
            id: `hist_${Date.now()}`,
            fileName: stData.outputFileName || analysis.fileName,
            mode: profile.mode,
            outputFormat: exportConfig.format,
            sampleRate: exportConfig.sampleRate,
            channelsBefore: analysis.channelClassification,
            lufsTarget: profile.outputLoudness,
            processedAt: new Date().toISOString(),
            duration: analysis.duration,
          });
          break;
        }
        if (stData.status === 'error') {
          throw new Error(stData.error || 'FFmpeg processing failed');
        }
      }
    } catch (err) {
      setExportStatus('error');
      setErrorMsg((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      {!analysis ? (
        <div className="studio-card rounded-xl border border-line bg-surface p-10 text-center space-y-3">
          <FileAudio className="w-7 h-7 text-indigo-500 dark:text-indigo-400 mx-auto" />
          <h2 className="text-lg font-semibold text-ink">No Active Track Selected for Export</h2>
          <p className="text-xs text-ink-muted">
            Load an audio file on the Dashboard or use Batch Queue to process multiple tracks.
          </p>
          <button
            type="button"
            onClick={onGoToDashboard}
            className="inline-flex items-center px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            Load Audio File
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Pre-Export Quality Validation Inspector */}
          <section className="studio-card relative overflow-hidden rounded-xl border border-line bg-surface p-5 pt-6 space-y-4">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-emerald-500 via-teal-500 to-sky-500" />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                <div>
                  <h2 className="text-sm font-semibold text-ink">
                    Pre-Export Quality Validation Gate
                  </h2>
                  <p className="text-xs text-ink-muted">
                    Inspects L/R independent levels, clipping, LUFS loudness, phase correlation, dropouts, and stem separation confidence before rendering.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <button
                  type="button"
                  onClick={onDownloadProject}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-well hover:border-emerald-500/60 text-ink text-xs font-medium cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  Save Complete Project (.aiss)
                </button>
                <button
                  type="button"
                  disabled={validating || isSeparating}
                  onClick={handleRunQualityCheck}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-500/45 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-800 dark:text-emerald-300 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {isSeparating
                    ? 'Waiting for Stem Separation...'
                    : validating
                    ? 'Running Acoustic Check...'
                    : 'Run Quality Validation'}
                </button>
              </div>
            </div>

            {validationError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-300">
                {validationError}
              </div>
            )}

            {validationReport && (
              <div className="rounded-lg border border-line bg-well p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    {validationReport.passed ? (
                      <>
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        <span className="text-emerald-800 dark:text-emerald-300">
                          Quality Gate Passed · Ready for Master Export
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                        <span className="text-amber-800 dark:text-amber-300">
                          Review Warnings Below Before Exporting
                        </span>
                      </>
                    )}
                  </div>
                  <span className="text-[11px] font-mono text-ink-muted">
                    Avg Stem Confidence: {validationReport.averageStemConfidence}%
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs border-t border-line pt-3">
                  <div>
                    <div className="text-ink-muted">Left RMS / Peak</div>
                    <div className="font-mono text-ink mt-0.5 tabular-nums">
                      {validationReport.leftRmsDb.toFixed(1)} / {validationReport.leftPeakDb.toFixed(1)} dB
                    </div>
                  </div>
                  <div>
                    <div className="text-ink-muted">Right RMS / Peak</div>
                    <div className="font-mono text-ink mt-0.5 tabular-nums">
                      {validationReport.rightRmsDb.toFixed(1)} / {validationReport.rightPeakDb.toFixed(1)} dB
                    </div>
                  </div>
                  <div>
                    <div className="text-ink-muted">L/R Balance Diff</div>
                    <div className="font-mono text-ink mt-0.5 tabular-nums">
                      {validationReport.channelBalanceDiffDb.toFixed(2)} dB
                    </div>
                  </div>
                  <div>
                    <div className="text-ink-muted">Phase Correlation</div>
                    <div className="font-mono text-ink mt-0.5 tabular-nums">
                      {validationReport.phaseCorrelation >= 0 ? '+' : ''}
                      {validationReport.phaseCorrelation.toFixed(2)}
                    </div>
                  </div>
                  <div>
                    <div className="text-ink-muted">Master Loudness</div>
                    <div className="font-mono text-ink mt-0.5 tabular-nums">
                      {validationReport.integratedLufs.toFixed(1)} LUFS
                    </div>
                  </div>
                  <div>
                    <div className="text-ink-muted">Signal Integrity</div>
                    <div
                      className={`font-mono mt-0.5 font-medium ${
                        validationReport.clippingDetected || validationReport.silenceOrDropoutDetected
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {validationReport.clippingDetected
                        ? 'Clipping Risk'
                        : validationReport.silenceOrDropoutDetected
                        ? 'Low/Silent Signal'
                        : 'No Clip · Clean'}
                    </div>
                  </div>
                </div>

                {validationReport.warnings.length > 0 && (
                  <div className="rounded border border-amber-500/35 bg-amber-500/10 p-3 space-y-1 text-xs text-amber-900 dark:text-amber-200">
                    {validationReport.warnings.map((w, i) => (
                      <div key={i} className="flex items-start gap-2">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                <p className="text-[11px] text-ink-muted border-t border-line pt-2.5">
                  {validationReport.disclaimer}
                </p>
              </div>
            )}
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Format, Export Target & Sample Rate Configuration */}
            <section className="studio-card lg:col-span-8 rounded-xl border border-line bg-surface p-5 space-y-6">
              <div>
                <h2 className="text-lg font-semibold text-ink">Export Center</h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  Render full-resolution stereo mixes, individual L/R channels, or isolated instrument stems using cached stem separation.
                </p>
              </div>

              {/* Export Target Choice */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-ink-2">Export Target</h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {(
                    [
                      ['stereo_mix', 'Final Stereo Mix', 'Full L+R spatial master'],
                      ['left_only', 'Left Channel Only', 'Isolated L output bus'],
                      ['right_only', 'Right Channel Only', 'Isolated R output bus'],
                      ['stem', 'Single Stem', 'Export one separated stem'],
                    ] as Array<[ExportTargetType, string, string]>
                  ).map(([targetKey, title, subtitle]) => {
                    const selected = activeTarget === targetKey;
                    const disabled = targetKey === 'stem' && stems.length === 0;
                    return (
                      <button
                        key={targetKey}
                        type="button"
                        disabled={disabled}
                        onClick={() =>
                          onChangeExportConfig({
                            ...exportConfig,
                            exportTarget: targetKey,
                            targetStemId: targetKey === 'stem' ? activeTargetStem : undefined,
                          })
                        }
                        className={`text-left rounded-lg border p-3 transition-colors cursor-pointer disabled:opacity-40 ${
                          selected
                            ? 'border-amber-500 bg-amber-500/12'
                            : 'border-line bg-well hover:border-line-strong'
                        }`}
                      >
                        <div className="text-xs font-semibold text-ink">{title}</div>
                        <div className="text-[11px] text-ink-muted mt-0.5">{subtitle}</div>
                      </button>
                    );
                  })}
                </div>

                {activeTarget === 'stem' && stems.length > 0 && (
                  <div className="pt-2">
                    <label className="block text-xs text-ink-muted mb-1">Select Stem to Export</label>
                    <select
                      value={activeTargetStem}
                      onChange={(e) =>
                        onChangeExportConfig({
                          ...exportConfig,
                          exportTarget: 'stem',
                          targetStemId: e.target.value as StemId,
                        })
                      }
                      className="w-full sm:w-72 rounded-lg border border-line-strong bg-well px-3 py-2 text-xs text-ink focus:outline-none focus:border-amber-500"
                    >
                      {stems.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.customName || s.name} ({s.confidence}% confidence)
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Output Format Grid */}
              <div className="pt-4 border-t border-line">
                <h3 className="text-xs font-semibold text-ink-2 mb-2.5">
                  Output Audio Format & Bit Depth / Bitrate
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {OUTPUT_FORMATS.map((fmt) => {
                    const active = exportConfig.format === fmt.value;
                    return (
                      <button
                        key={fmt.value}
                        type="button"
                        onClick={() =>
                          onChangeExportConfig({ ...exportConfig, format: fmt.value })
                        }
                        className={`text-left rounded-lg border px-3.5 py-2.5 transition-colors flex items-center justify-between cursor-pointer ${
                          active
                            ? 'border-amber-500 bg-amber-500/12'
                            : 'border-line bg-well hover:border-line-strong'
                        }`}
                      >
                        <div>
                          <div className="text-xs font-semibold text-ink">{fmt.title}</div>
                          <div className="text-[11px] text-ink-muted">{fmt.spec}</div>
                        </div>
                        {active && <CheckCircle2 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Sample Rate & Naming */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 pt-4 border-t border-line">
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-xs font-semibold text-ink-2">Sample Rate</label>
                    <span className="text-[11px] font-mono text-ink-muted">
                      {exportConfig.sampleRate === analysis.sampleRate
                        ? 'Matches source (Zero resampling)'
                        : `Source: ${(analysis.sampleRate / 1000).toFixed(1)} kHz`}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {SAMPLE_RATES.map((sr) => (
                      <button
                        key={sr}
                        type="button"
                        onClick={() => onChangeExportConfig({ ...exportConfig, sampleRate: sr })}
                        className={`py-2 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                          exportConfig.sampleRate === sr
                            ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-semibold'
                            : 'border-line bg-well text-ink-2 hover:border-line-strong'
                        }`}
                      >
                        {(sr / 1000).toFixed(1)}k
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-ink-2 mb-1.5">
                      Filename Suffix
                    </label>
                    <input
                      type="text"
                      value={exportConfig.fileNameSuffix}
                      onChange={(e) =>
                        onChangeExportConfig({ ...exportConfig, fileNameSuffix: e.target.value })
                      }
                      className="w-full rounded-lg border border-line-strong bg-well px-3 py-2 text-xs font-mono text-ink focus:outline-none focus:border-amber-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-ink-2 mb-1.5">
                      Target Output Folder / Destination Label
                    </label>
                    <div className="flex items-center gap-2 rounded-lg border border-line bg-well px-3 py-2 text-xs font-mono text-ink-muted">
                      <HardDrive className="w-3.5 h-3.5 text-ink-soft shrink-0" />
                      <input
                        type="text"
                        value={exportConfig.outputFolderLabel}
                        onChange={(e) =>
                          onChangeExportConfig({
                            ...exportConfig,
                            outputFolderLabel: e.target.value,
                          })
                        }
                        className="w-full bg-transparent text-ink focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Render Action & Summary Card */}
            <section className="studio-card lg:col-span-4 relative overflow-hidden rounded-xl border border-line bg-surface p-5 pt-6 space-y-5">
              <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-amber-500 via-orange-500 to-rose-500" />
              <div>
                <h3 className="text-sm font-semibold text-ink">Render Summary</h3>
                <p className="text-xs text-ink-muted mt-0.5 truncate">{analysis.fileName}</p>
              </div>

              <dl className="space-y-2.5 text-xs border-t border-b border-line py-4">
                <div className="flex justify-between">
                  <dt className="text-ink-muted">Export Engine</dt>
                  <dd className="text-ink font-medium">
                    {isSeparating
                      ? 'Separating Stems...'
                      : stems.length > 0
                      ? `Multi-Stem (${stems.length} ch)`
                      : 'Single-Bus Stereoizer'}
                  </dd>
                </div>
                {stems.length > 0 && vocalRoutingLabel && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-ink-muted shrink-0">Vocal Routing</dt>
                    <dd className="text-ink font-medium text-right">{vocalRoutingLabel}</dd>
                  </div>
                )}
                <div className="flex justify-between">
                  <dt className="text-ink-muted">Conversion Mode</dt>
                  <dd className="text-ink font-medium">
                    {MODE_DESCRIPTIONS[profile.mode].name}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-ink-muted">Stereo Width / Vocal Lock</dt>
                  <dd className="font-mono text-ink tabular-nums">
                    {profile.stereoWidth}% · {profile.vocalCenter}%
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-ink-muted">Noise / Click Reduction</dt>
                  <dd className="font-mono text-ink tabular-nums">
                    {profile.noiseReduction}% / {profile.clickPopReduction}%
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-ink-muted">Target Loudness</dt>
                  <dd className="font-mono text-ink tabular-nums">
                    {profile.loudnessNormEnabled ? `${profile.outputLoudness} LUFS` : 'Unnormalized'}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-ink-muted">True-Peak Limiter</dt>
                  <dd className="font-mono text-emerald-700 dark:text-emerald-400 font-medium">
                    {profile.distortionGuard ? '-1.0 dBTP Active' : 'Bypassed'}
                  </dd>
                </div>
              </dl>

              {exportStatus === 'processing' && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-mono">
                    <span className="text-amber-700 dark:text-amber-400 font-medium">Rendering Audio Master...</span>
                    <span className="text-ink-2 tabular-nums">{progress}%</span>
                  </div>
                  <div className="h-2 rounded-full bg-inset overflow-hidden border border-line">
                    <div
                      className="h-full bg-gradient-to-r from-amber-500 to-orange-500 transition-[width] duration-200"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>
              )}

              {exportStatus === 'error' && errorMsg && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-800 dark:text-rose-300">
                  {errorMsg}
                </div>
              )}

              {exportStatus === 'completed' && downloadUrl && (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3.5 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Render Ready</span>
                  </div>
                  <div className="text-[11px] font-mono text-ink-2 break-all">
                    {outputFileName}
                  </div>
                  <button
                    type="button"
                    disabled={isDownloading}
                    onClick={handleDownload}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    {isDownloading ? 'Downloading Audio...' : 'Download Processed Audio'}
                  </button>
                </div>
              )}

              <button
                type="button"
                disabled={exportStatus === 'processing' || isSeparating}
                onClick={handleExport}
                className="w-full py-2.5 px-4 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-semibold text-sm shadow-sm transition-all disabled:opacity-50 cursor-pointer"
              >
                {isSeparating
                  ? 'Waiting for Stem Separation...'
                  : exportStatus === 'processing'
                  ? 'Processing Audio...'
                  : activeTarget === 'left_only'
                  ? 'Render Left Channel Only'
                  : activeTarget === 'right_only'
                  ? 'Render Right Channel Only'
                  : activeTarget === 'stem'
                  ? 'Render Isolated Stem'
                  : 'Render & Export Stereo'}
              </button>
            </section>
          </div>
        </div>
      )}

      {/* Offline Engine, Python Architecture & Windows Desktop Packaging Documentation */}
      <section className="studio-card rounded-xl border border-line bg-surface p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-violet-600 dark:text-violet-400" />
          <h3 className="text-sm font-semibold text-ink">
            AI Stereo Studio Desktop App, PyTorch Demucs & Packaging Reference
          </h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-ink-muted leading-relaxed">
          <div className="rounded-lg border border-line bg-well p-4 space-y-1.5">
            <div className="font-semibold text-ink">PySide6 + PyTorch + Hybrid Demucs Desktop</div>
            <p>
              Full Windows desktop GUI at <code className="text-amber-700 dark:text-amber-300">desktop/ai_stereo_studio.py</code> featuring PyTorch/CUDA auto-detection, local <code className="text-amber-700 dark:text-amber-300">models/</code> management, draggable stereo soundstage, and 12-step stem separation (<code className="text-amber-700 dark:text-amber-300">desktop/requirements_desktop.txt</code>).
            </p>
          </div>
          <div className="rounded-lg border border-line bg-well p-4 space-y-1.5">
            <div className="font-semibold text-ink">Windows Portable & .exe Build</div>
            <p>
              Run <code className="text-amber-700 dark:text-amber-300">packaging\build_windows.bat</code> with PyInstaller and Inno Setup to bundle the PySide6 desktop app, DSP engine, FFmpeg binaries, and sample suite into a portable Windows build or <code className="text-amber-700 dark:text-amber-300">.exe</code> installer.
            </p>
          </div>
          <div className="rounded-lg border border-line bg-well p-4 space-y-1.5">
            <div className="font-semibold text-ink">Acoustic Honesty Standard</div>
            <p>
              All core mono-to-stereo separation and mixing runs locally without cloud requirements. Confidence indicators report real stem energy and overlap, and upmixed mono recordings are never misrepresented as native studio stereo masters.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
