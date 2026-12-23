import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookmarkPlus,
  Brain,
  CheckCircle2,
  FolderOpen,
  Headphones,
  Layers,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  Wand2,
} from 'lucide-react';
import type { ChannelMonitorMode, WebAudioStudioEngine } from '../audio/webAudioEngine';
import type {
  AiMasteringAdvice,
  AudioAnalysis,
  ConversionMode,
  MasteringPreset,
  ProcessingProfile,
  QualityEngineMode,
  SavedMixingPreset,
  StemChannel,
  StemId,
  VocalRoutingAnalysis,
  VocalRoutingConfig,
} from '../types/audio';
import {
  DEFAULT_PROFILE,
  EQ_LABELS,
  MASTERING_PRESETS,
  MODE_DESCRIPTIONS,
} from '../types/audio';
import { fetchJson } from '../utils/api';
import { AnalyzersPanel, DualWaveformDisplay } from './AudioVisualizers';
import { StemMixerAndStage } from './StemMixerAndStage';

interface StudioWorkspaceProps {
  analysis: AudioAnalysis | null;
  engine: WebAudioStudioEngine;
  profile: ProcessingProfile;
  stems: StemChannel[];
  selectedModelId: string;
  isSeparating: boolean;
  separationStepLabel: string;
  vocalRoutingConfig: VocalRoutingConfig;
  vocalRoutingAnalysis: VocalRoutingAnalysis | null;
  isUpdatingVocalRouting: boolean;
  onChangeVocalRouting: (patch: Partial<VocalRoutingConfig>) => void;
  onStemReplaced: (stemId: StemId) => void;
  monitorMode: ChannelMonitorMode;
  masterVolume: number;
  customPresets: SavedMixingPreset[];
  onChangeProfile: (next: ProcessingProfile) => void;
  onSelectModel: (modelId: string) => void;
  onRunSeparation: (modelId?: string) => void;
  onChangeStems: (next: StemChannel[]) => void;
  onChangeMonitorMode: (mode: ChannelMonitorMode) => void;
  onChangeMasterVolume: (vol: number) => void;
  onExportSingleStem: (stemId: StemId) => void;
  onSaveCustomPreset: (name: string) => void;
  onApplyCustomPreset: (preset: SavedMixingPreset) => void;
  onDeleteCustomPreset: (id: string) => void;
  onDownloadProject: () => void;
  onImportProject: (file: File) => void;
  onGoToExport: () => void;
  onGoToDashboard: () => void;
}

type StudioTab = 'stems' | 'stereo' | 'restoration' | 'eq' | 'mastering';

const EQ_PRESETS: Record<string, { label: string; bands: number[] }> = {
  flat: { label: 'Flat', bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  vocal: { label: 'Vocal Presence', bands: [-3, -2, -1, 0, 1.5, 2.5, 3.5, 3, 1.5, 0.5] },
  vintage: { label: 'Warm Vintage', bands: [1.5, 2, 1.5, 0.5, 0, -0.5, 1.5, 2.5, 2, 1] },
  air: { label: 'Air & Clarity', bands: [0, 0, -1, -1, 0, 1, 2, 3, 4, 3.5] },
  bass: { label: 'Tight Bass', bands: [-2, 2.5, 3, 1, -1, 0, 1, 1.5, 1, 0.5] },
};

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const tenths = Math.floor((sec % 1) * 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
}

export const StudioWorkspace: React.FC<StudioWorkspaceProps> = ({
  analysis,
  engine,
  profile,
  stems,
  selectedModelId,
  isSeparating,
  separationStepLabel,
  vocalRoutingConfig,
  vocalRoutingAnalysis,
  isUpdatingVocalRouting,
  onChangeVocalRouting,
  onStemReplaced,
  monitorMode,
  masterVolume,
  customPresets,
  onChangeProfile,
  onSelectModel,
  onRunSeparation,
  onChangeStems,
  onChangeMonitorMode,
  onChangeMasterVolume,
  onExportSingleStem,
  onSaveCustomPreset,
  onApplyCustomPreset,
  onDeleteCustomPreset,
  onDownloadProject,
  onImportProject,
  onGoToExport,
  onGoToDashboard,
}) => {
  const [activeTab, setActiveTab] = useState<StudioTab>('stems');
  const [isPlaying, setIsPlaying] = useState(false);
  const [bypassOriginal, setBypassOriginal] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopStart, setLoopStart] = useState(0);
  const [loopEnd, setLoopEnd] = useState(0);
  const [presetNameInput, setPresetNameInput] = useState('');
  const projectImportInputRef = useRef<HTMLInputElement | null>(null);

  const [aiLoading, setAiLoading] = useState(false);
  const [aiAdvice, setAiAdvice] = useState<AiMasteringAdvice | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    setAiAdvice(null);
    setAiError(null);
    setLoopEnabled(false);
    setLoopStart(0);
    setLoopEnd(analysis?.duration ?? 0);
    setIsPlaying(false);
    setCurrentTime(0);
  }, [analysis?.fileId]);

  useEffect(() => {
    engine.applyProfile(profile);
  }, [engine, profile]);

  useEffect(() => {
    if (!isPlaying) return;
    const id = window.setInterval(() => {
      setCurrentTime(engine.getCurrentTime());
      if (!engine.getIsPlaying()) {
        setIsPlaying(false);
      }
    }, 60);
    return () => window.clearInterval(id);
  }, [isPlaying, engine]);

  if (!analysis) {
    return (
      <div className="studio-card rounded-xl border border-line bg-surface p-12 text-center space-y-4">
        <div className="w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
          <Sliders className="w-6 h-6 text-amber-700 dark:text-amber-400" />
        </div>
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-ink">No Audio Loaded in Studio</h2>
          <p className="text-sm text-ink-muted max-w-md mx-auto">
            Upload a mono or dual-mono track or choose a built-in mono test recording from the Dashboard to begin acoustic inspection and stereo conversion.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToDashboard}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-semibold text-sm shadow-sm transition-colors cursor-pointer"
        >
          Go to Dashboard
        </button>
      </div>
    );
  }

  const togglePlay = async () => {
    if (isPlaying) {
      engine.pause();
      setIsPlaying(false);
    } else {
      await engine.play(profile);
      setIsPlaying(true);
    }
  };

  const handleStop = () => {
    engine.stop();
    setIsPlaying(false);
    setCurrentTime(0);
  };

  const handleToggleBypass = (original: boolean) => {
    setBypassOriginal(original);
    engine.setBypassOriginal(original);
  };

  const handleSeek = (sec: number) => {
    engine.seek(sec, profile);
    setCurrentTime(sec);
  };

  const handleLoopChange = (start: number, end: number) => {
    setLoopStart(start);
    setLoopEnd(end);
    setLoopEnabled(true);
    engine.setLoopRegion(true, start, end);
  };

  const toggleLoop = () => {
    const next = !loopEnabled;
    setLoopEnabled(next);
    const start = loopEnd > loopStart + 0.1 ? loopStart : 0;
    const end = loopEnd > loopStart + 0.1 ? loopEnd : analysis.duration;
    setLoopStart(start);
    setLoopEnd(end);
    engine.setLoopRegion(next, start, end);
  };

  const selectMode = (mode: ConversionMode) => {
    const defaults = MODE_DESCRIPTIONS[mode].defaults;
    onChangeProfile({
      ...profile,
      ...defaults,
      mode,
    });
  };

  const handleAutoEnhance = () => {
    onChangeProfile({ ...analysis.recommendedProfile });
  };

  const handleRequestAiAdvice = async () => {
    setAiLoading(true);
    setAiError(null);
    try {
      const data = await fetchJson<{ advice: AiMasteringAdvice }>('/api/ai-advisor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId: analysis.fileId }),
      });
      setAiAdvice(data.advice);
    } catch (err) {
      setAiError((err as Error).message);
    } finally {
      setAiLoading(false);
    }
  };

  const applyAiAdvice = () => {
    if (!aiAdvice) return;
    const mode = aiAdvice.recommendedMode;
    onChangeProfile({
      ...profile,
      ...MODE_DESCRIPTIONS[mode].defaults,
      ...aiAdvice.suggestedAdjustments,
      mode,
    });
  };

  const updateField = <K extends keyof ProcessingProfile>(key: K, val: ProcessingProfile[K]) => {
    onChangeProfile({ ...profile, [key]: val });
  };

  return (
    <div className="space-y-5">
      {/* Acoustic Analysis Summary Strip */}
      <section className="studio-card rounded-xl border border-line bg-surface overflow-hidden">
        <div className="h-1 w-full bg-gradient-to-r from-amber-500 via-rose-500 to-sky-500" />
        <div className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-base font-semibold text-ink truncate max-w-md">
                {analysis.fileName}
              </h2>
              <span className="text-xs font-mono text-amber-700 dark:text-amber-400">
                {analysis.channelClassification}
              </span>
            </div>
            <div className="text-xs font-mono text-ink-muted flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>{analysis.format} ({analysis.codec})</span>
              <span aria-hidden="true">·</span>
              <span>{(analysis.sampleRate / 1000).toFixed(1)} kHz</span>
              <span aria-hidden="true">·</span>
              <span>{analysis.bitDepth ? `${analysis.bitDepth}-bit` : `${analysis.bitrate ?? '—'} kbps`}</span>
              <span aria-hidden="true">·</span>
              <span>{analysis.duration.toFixed(2)}s</span>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <input
              ref={projectImportInputRef}
              type="file"
              accept=".aiss,.json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) onImportProject(file);
              }}
            />
            <button
              type="button"
              onClick={onDownloadProject}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line-strong bg-surface-elev hover:bg-well hover:border-emerald-500/50 text-ink-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="Save complete project (.aiss)"
            >
              <Save className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
              Save Project (.aiss)
            </button>
            <button
              type="button"
              onClick={() => projectImportInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line-strong bg-surface-elev hover:bg-well hover:border-amber-500/50 text-ink-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="Open saved .aiss project file (use Load Audio for audio tracks)"
            >
              <FolderOpen className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
              Open Project (.aiss)
            </button>
            <button
              type="button"
              onClick={handleAutoEnhance}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Wand2 className="w-3.5 h-3.5" />
              Auto-Enhance
            </button>
            <button
              type="button"
              onClick={handleRequestAiAdvice}
              disabled={aiLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 text-sky-800 dark:text-sky-300 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Brain className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400" />
              {aiLoading ? 'Consulting AI...' : 'AI Advisor'}
            </button>
            <button
              type="button"
              onClick={onGoToExport}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 text-xs font-semibold shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Quality & Export</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Measured Acoustic Metrics Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 pt-3 border-t border-line text-xs">
          <div>
            <div className="text-ink-muted">Peak / True Peak</div>
            <div className="font-mono text-ink mt-0.5 tabular-nums">
              {analysis.peakDb.toFixed(1)} / {analysis.truePeakDb.toFixed(1)} dB
            </div>
          </div>
          <div>
            <div className="text-ink-muted">RMS Level</div>
            <div className="font-mono text-ink mt-0.5 tabular-nums">
              {analysis.rmsDb.toFixed(1)} dBFS
            </div>
          </div>
          <div>
            <div className="text-ink-muted">Integrated Loudness</div>
            <div className="font-mono text-ink mt-0.5 tabular-nums">
              {analysis.integratedLufs.toFixed(1)} LUFS
            </div>
          </div>
          <div>
            <div className="text-ink-muted">Loudness Range</div>
            <div className="font-mono text-ink mt-0.5 tabular-nums">
              {analysis.lra.toFixed(1)} LU
            </div>
          </div>
          <div>
            <div className="text-ink-muted">Noise Floor Est.</div>
            <div className="font-mono text-ink mt-0.5 tabular-nums">
              {analysis.noiseFloorDb.toFixed(1)} dBFS
            </div>
          </div>
          <div>
            <div className="text-ink-muted">Stereo Correlation</div>
            <div className="font-mono text-ink mt-0.5 tabular-nums">
              +{analysis.stereoCorrelation.toFixed(2)}
            </div>
          </div>
          <div>
            <div className="text-ink-muted">Clipping Guard</div>
            <div
              className={`font-mono mt-0.5 flex items-center gap-1 ${
                analysis.clippingDetected ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {analysis.clippingDetected ? (
                <>
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Detected ({analysis.clippedSamples})</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Clean</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Auto-Recommendation or AI Advisor Banner */}
        <div className="pt-2 border-t border-line flex flex-col gap-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 text-ink-2">
            <span>
              <strong className="text-amber-700 dark:text-amber-400 font-medium">Diagnostic Recommendation:</strong>{' '}
              {analysis.recommendedReason}
            </span>
          </div>

          {aiError && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-3">
              <span>
                AI Mastering Advisor temporarily busy: {aiError} All local stem separation, DSP modes, and Auto-Enhance tools remain active offline.
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleAutoEnhance}
                  className="px-2.5 py-1 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-300 font-medium cursor-pointer"
                >
                  Apply Local Auto-Enhance
                </button>
                <button
                  type="button"
                  disabled={aiLoading}
                  onClick={handleRequestAiAdvice}
                  className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold cursor-pointer disabled:opacity-50"
                >
                  {aiLoading ? 'Retrying...' : 'Retry AI Advisor'}
                </button>
              </div>
            </div>
          )}

          {aiAdvice && (
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="text-sky-800 dark:text-sky-300 font-semibold">
                  AI Mastering Advisor · {aiAdvice.programType} · Suggested:{' '}
                  {MODE_DESCRIPTIONS[aiAdvice.recommendedMode]?.name}
                </div>
                <p className="text-ink-2 leading-relaxed">{aiAdvice.rationale}</p>
                <p className="text-ink-muted">{aiAdvice.masteringNotes}</p>
                {aiAdvice.warnings.length > 0 && (
                  <p className="text-amber-800 dark:text-amber-300 font-mono">
                    Notes: {aiAdvice.warnings.join(' · ')}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={applyAiAdvice}
                className="px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                Apply AI Profile
              </button>
            </div>
          )}
        </div>
        </div>
      </section>

      {/* Transport & A/B Comparison Bar */}
      <section className="studio-card rounded-xl border border-line bg-surface overflow-hidden">
        <div className="h-0.5 w-full bg-gradient-to-r from-sky-500 via-violet-500 to-amber-500" />
        <div className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          {/* Playback Controls */}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-semibold text-xs shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {isPlaying ? 'Pause' : 'Play Preview'}
            </button>
            <button
              type="button"
              onClick={handleStop}
              aria-label="Stop playback"
              className="p-2 rounded-lg border border-line-strong bg-surface-elev hover:bg-well hover:border-amber-500/50 text-ink-2 transition-colors cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleLoop}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                loopEnabled
                  ? 'border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                  : 'border-line-strong bg-surface-elev text-ink-2 hover:bg-surface-elev'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              {loopEnabled ? `Loop ${formatTime(loopStart)}–${formatTime(loopEnd)}` : 'Loop Region'}
            </button>
            <span className="font-mono text-xs text-ink-2 tabular-nums ml-2">
              {formatTime(currentTime)} / {formatTime(analysis.duration)}
            </span>
          </div>

          {/* Real-Time A/B Toggle, L/R Channel Solo & Master Volume */}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-inset border border-line">
              <Volume2 className="w-3.5 h-3.5 text-ink-muted" />
              <span className="text-[11px] font-mono text-ink-muted">Master</span>
              <input
                type="range"
                min={0}
                max={150}
                step={1}
                value={Math.round(masterVolume * 100)}
                aria-label="Master Volume"
                onChange={(e) => onChangeMasterVolume(Number(e.target.value) / 100)}
                className="studio-slider w-20"
              />
              <span className="text-[11px] font-mono text-amber-700 dark:text-amber-400 w-9 text-right tabular-nums">
                {Math.round(masterVolume * 100)}%
              </span>
            </div>

            <div className="inline-flex items-center p-1 rounded-lg bg-inset border border-line text-[11px]">
              {(
                [
                  ['left_solo', 'L Solo'],
                  ['both', 'L+R'],
                  ['right_solo', 'R Solo'],
                ] as Array<[ChannelMonitorMode, string]>
              ).map(([modeKey, label]) => (
                <button
                  key={modeKey}
                  type="button"
                  onClick={() => onChangeMonitorMode(modeKey)}
                  className={`px-2 py-1 rounded-md font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    monitorMode === modeKey
                      ? 'bg-sky-500 text-slate-950 font-semibold'
                      : 'text-ink-muted hover:text-ink-2'
                  }`}
                  title="Audition Left, Stereo L+R, or Right channel independently"
                >
                  <Headphones className="w-3 h-3 inline mr-1" />
                  {label}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center p-1 rounded-lg bg-inset border border-line">
              <button
                type="button"
                onClick={() => handleToggleBypass(true)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  bypassOriginal
                    ? 'bg-slate-800 text-white dark:bg-slate-700 dark:text-white'
                    : 'text-ink-muted hover:text-ink-2'
                }`}
              >
                A · Original Input
              </button>
              <button
                type="button"
                onClick={() => handleToggleBypass(false)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  !bypassOriginal
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-ink-muted hover:text-ink-2'
                }`}
              >
                B · AI Stereo Processed
              </button>
            </div>
          </div>
        </div>

        {/* Dual L/R Waveform Display */}
        <DualWaveformDisplay
          analysis={analysis}
          engine={engine}
          profile={profile}
          isPlaying={isPlaying}
          bypassOriginal={bypassOriginal}
          loopEnabled={loopEnabled}
          loopStart={loopStart}
          loopEnd={loopEnd}
          onSeek={handleSeek}
          onLoopChange={handleLoopChange}
        />

        {/* Real-time Spectrum & Vectorscope */}
        <AnalyzersPanel
          engine={engine}
          isPlaying={isPlaying}
          bypassOriginal={bypassOriginal}
        />
        </div>
      </section>

      {/* Enhancement Studio Control Rack */}
      <section className="studio-card rounded-xl border border-line bg-surface overflow-hidden">
        <div className="h-0.5 w-full bg-gradient-to-r from-violet-500 via-sky-500 to-emerald-500" />
        {/* Rack Navigation Header */}
        <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-3 bg-surface-elev/40">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-inset border border-line overflow-x-auto">
            {(
              [
                ['stems', 'Stems & Stereo Field'],
                ['stereo', 'Stereo Conversion & Presets'],
                ['restoration', 'Audio Restoration'],
                ['eq', '10-Band Equalizer'],
                ['mastering', 'Dynamics & Mastering'],
              ] as Array<[StudioTab, string]>
            ).map(([tabKey, label]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => setActiveTab(tabKey)}
                className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 ${
                  activeTab === tabKey
                    ? 'bg-surface border border-line shadow-xs text-amber-700 dark:text-amber-400'
                    : 'border border-transparent text-ink-muted hover:text-ink'
                }`}
              >
                {tabKey === 'stems' && <Layers className="w-3.5 h-3.5" />}
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onChangeProfile({ ...DEFAULT_PROFILE })}
            className="inline-flex items-center gap-1.5 text-xs text-ink-muted hover:text-ink transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset All Controls
          </button>
        </div>

        {/* Rack Body */}
        <div className="p-5">
          {activeTab === 'stems' && (
            <StemMixerAndStage
              fileId={analysis.fileId}
              duration={analysis.duration}
              currentTime={currentTime}
              onSeek={handleSeek}
              stems={stems}
              selectedModelId={selectedModelId}
              isSeparating={isSeparating}
              separationStepLabel={separationStepLabel}
              vocalRoutingConfig={vocalRoutingConfig}
              vocalRoutingAnalysis={vocalRoutingAnalysis}
              isUpdatingVocalRouting={isUpdatingVocalRouting}
              onChangeVocalRouting={onChangeVocalRouting}
              onStemReplaced={onStemReplaced}
              isPlaying={isPlaying}
              monitorMode={monitorMode}
              engine={engine}
              onSelectModel={onSelectModel}
              onRunSeparation={onRunSeparation}
              onChangeStems={onChangeStems}
              onChangeMonitorMode={onChangeMonitorMode}
              onExportSingleStem={onExportSingleStem}
            />
          )}

          {activeTab === 'stereo' && (
            <div className="space-y-6">
              {/* 5 Modes */}
              <div>
                <h3 className="text-xs font-semibold text-ink-2 mb-3">
                  Select Mono-to-Stereo Conversion Engine Mode
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                  {(Object.keys(MODE_DESCRIPTIONS) as ConversionMode[]).map((modeKey) => {
                    const info = MODE_DESCRIPTIONS[modeKey];
                    const selected = profile.mode === modeKey;
                    return (
                      <button
                        key={modeKey}
                        type="button"
                        onClick={() => selectMode(modeKey)}
                        className={`text-left rounded-lg border p-3.5 transition-colors flex flex-col justify-between gap-2 cursor-pointer ${
                          selected
                            ? 'border-amber-500 bg-amber-500/10'
                            : 'border-line bg-well hover:border-line-strong'
                        }`}
                      >
                        <div>
                          <div className="text-[11px] font-mono text-amber-700 dark:text-amber-400">{info.code}</div>
                          <div className="text-sm font-semibold text-ink mt-0.5">
                            {info.name}
                          </div>
                          <p className="text-xs text-ink-muted mt-1.5 leading-relaxed">
                            {info.summary}
                          </p>
                        </div>
                        <p className="text-[11px] text-ink-soft pt-2 border-t border-line leading-snug">
                          {info.dspMechanism}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Precision Stereo Imaging Sliders */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-5 pt-4 border-t border-line">
                <StudioSlider
                  label="Stereo Width"
                  value={profile.stereoWidth}
                  min={0}
                  max={200}
                  step={1}
                  unit="%"
                  onChange={(v) => updateField('stereoWidth', v)}
                  hint="0% Mono · 100% Natural · 200% Wide"
                />
                <StudioSlider
                  label="L / R Balance"
                  value={profile.balance}
                  min={-50}
                  max={50}
                  step={1}
                  unit={profile.balance === 0 ? 'C' : profile.balance < 0 ? 'L' : 'R'}
                  formatVal={(v) => (v === 0 ? 'Center' : `${v < 0 ? 'L' : 'R'} ${Math.abs(v)}%`)}
                  onChange={(v) => updateField('balance', v)}
                  hint="Correct channel drift"
                />
                <StudioSlider
                  label="Vocal Center Anchor"
                  value={profile.vocalCenter}
                  min={0}
                  max={100}
                  step={1}
                  unit="%"
                  onChange={(v) => updateField('vocalCenter', v)}
                  hint="Locks lead voice/midrange center"
                />
                <StudioSlider
                  label="Stereo Ambience"
                  value={profile.stereoAmbience}
                  min={0}
                  max={100}
                  step={1}
                  unit="%"
                  onChange={(v) => updateField('stereoAmbience', v)}
                  hint="Early room spatial cues"
                />
                <StudioSlider
                  label="Diffused Reverb"
                  value={profile.reverb}
                  min={0}
                  max={100}
                  step={1}
                  unit="%"
                  onChange={(v) => updateField('reverb', v)}
                  hint="Damped velvet stereo tail"
                />
              </div>
            </div>
          )}

          {activeTab === 'restoration' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-5">
                <StudioSlider
                  label="Background Noise Reduction"
                  value={profile.noiseReduction}
                  min={0}
                  max={100}
                  step={1}
                  unit="%"
                  onChange={(v) => updateField('noiseReduction', v)}
                  hint="FFT spectral broadband denoise"
                />
                <StudioSlider
                  label="Click & Pop Reduction"
                  value={profile.clickPopReduction}
                  min={0}
                  max={100}
                  step={1}
                  unit="%"
                  onChange={(v) => updateField('clickPopReduction', v)}
                  hint="Impulse crackle & vinyl pop repair"
                />
                <StudioSlider
                  label="High-Frequency Clarity"
                  value={profile.highFreqClarity}
                  min={0}
                  max={100}
                  step={1}
                  unit="%"
                  onChange={(v) => updateField('highFreqClarity', v)}
                  hint="3.4 kHz vocal intelligibility presence"
                />
              </div>

              <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <ToggleOption
                  title="Hiss & Mains Hum Removal"
                  description="Applies narrow 50/60 Hz harmonic notches and high-frequency tape hiss roll-off."
                  checked={profile.hissHumRemoval}
                  onChange={(checked) => updateField('hissHumRemoval', checked)}
                >
                  <div className="flex items-center gap-2 mt-2">
                    <span className="text-[11px] font-mono text-ink-muted">Mains Freq:</span>
                    {([50, 60] as const).map((hz) => (
                      <button
                        key={hz}
                        type="button"
                        onClick={() => updateField('humFrequency', hz)}
                        className={`px-2 py-0.5 rounded text-[11px] font-mono cursor-pointer ${
                          profile.humFrequency === hz
                            ? 'bg-amber-500 text-slate-950 font-semibold'
                            : 'bg-surface-elev text-ink-2'
                        }`}
                      >
                        {hz} Hz
                      </button>
                    ))}
                  </div>
                </ToggleOption>

                <ToggleOption
                  title="Low-Frequency Cleanup"
                  description="2nd-order 65 Hz high-pass filter removes mic handling thumps and subsonic rumble."
                  checked={profile.lowFreqCleanup}
                  onChange={(checked) => updateField('lowFreqCleanup', checked)}
                />

                <ToggleOption
                  title="Distortion Guard & Limiter"
                  description="Engages lookahead soft-clip recovery and -1.0 dBTP brickwall limiting to prevent clipping."
                  checked={profile.distortionGuard}
                  onChange={(checked) => updateField('distortionGuard', checked)}
                />
              </div>
            </div>
          )}

          {activeTab === 'eq' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-ink-muted">
                  10-Band Parametric Equalizer (−12 dB to +12 dB per band)
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {Object.entries(EQ_PRESETS).map(([key, preset]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => updateField('eqBands', [...preset.bands])}
                      className="px-3 py-1 rounded-md border border-line-strong bg-well hover:border-amber-500/50 text-xs text-ink-2 transition-colors cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-5 sm:grid-cols-10 gap-3 pt-2">
                {EQ_LABELS.map((label, idx) => {
                  const val = profile.eqBands[idx] ?? 0;
                  return (
                    <div
                      key={label}
                      className="rounded-lg border border-line bg-well p-3 flex flex-col items-center gap-3"
                    >
                      <span className="text-[11px] font-mono text-amber-700 dark:text-amber-400 tabular-nums">
                        {val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1)}
                      </span>
                      <div className="h-36 flex items-center justify-center">
                        <input
                          type="range"
                          min={-12}
                          max={12}
                          step={0.5}
                          value={val}
                          aria-label={`${label} EQ gain`}
                          onChange={(e) => {
                            const next = [...profile.eqBands];
                            next[idx] = Number.parseFloat(e.target.value);
                            updateField('eqBands', next);
                          }}
                          className="studio-slider w-32 -rotate-90"
                        />
                      </div>
                      <span className="text-[11px] font-mono text-ink-muted">{label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeTab === 'mastering' && (
            <div className="space-y-6">
              {/* 3 Required Mastering Presets */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-ink-2">
                  Mastering Style Presets
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {(Object.keys(MASTERING_PRESETS) as MasteringPreset[]).map((presetKey) => {
                    const preset = MASTERING_PRESETS[presetKey];
                    const selected = profile.masteringPreset === presetKey;
                    return (
                      <button
                        key={presetKey}
                        type="button"
                        onClick={() => onChangeProfile({ ...profile, ...preset.patch })}
                        className={`text-left rounded-lg border p-3.5 transition-colors cursor-pointer ${
                          selected
                            ? 'border-amber-500 bg-amber-500/10'
                            : 'border-line bg-well hover:border-line-strong'
                        }`}
                      >
                        <div className="text-xs font-semibold text-ink">{preset.name}</div>
                        <p className="text-[11px] text-ink-muted mt-1 leading-relaxed">
                          {preset.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 pt-4 border-t border-line">
                <StudioSlider
                  label="Bass Enhancement"
                  value={profile.bassEnhancement}
                  min={-12}
                  max={12}
                  step={0.5}
                  unit=" dB"
                  onChange={(v) => updateField('bassEnhancement', v)}
                  hint="105 Hz mono-locked low shelf"
                />
                <StudioSlider
                  label="Treble Enhancement"
                  value={profile.trebleEnhancement}
                  min={-12}
                  max={12}
                  step={0.5}
                  unit=" dB"
                  onChange={(v) => updateField('trebleEnhancement', v)}
                  hint="7.5 kHz harmonic air shelf"
                />
                <StudioSlider
                  label="Compression Intensity"
                  value={profile.compressionIntensity}
                  min={0}
                  max={100}
                  step={1}
                  unit="%"
                  onChange={(v) => updateField('compressionIntensity', v)}
                  hint="Gentle dynamic range glue"
                />
                <StudioSlider
                  label="Target Output Loudness"
                  value={profile.outputLoudness}
                  min={-23}
                  max={-9}
                  step={0.5}
                  unit=" LUFS"
                  onChange={(v) => updateField('outputLoudness', v)}
                  hint="-14 Streaming · -16 Broadcast"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-line">
                <ToggleOption
                  title="EBU R128 Loudness Normalization"
                  description="Normalizes integrated program loudness to your target LUFS with -1.0 dBTP true-peak ceiling."
                  checked={profile.loudnessNormEnabled}
                  onChange={(checked) => updateField('loudnessNormEnabled', checked)}
                />

                <div className="rounded-lg border border-line bg-well p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-ink-2">
                      Processing Engine Quality Tier
                    </span>
                    <Sparkles className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    {(
                      [
                        ['fast_dsp', 'Fast DSP'],
                        ['studio_precision', 'Studio Precision'],
                        ['ai_hybrid', 'AI Hybrid'],
                      ] as Array<[QualityEngineMode, string]>
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => updateField('qualityMode', key)}
                        className={`px-2.5 py-2 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                          profile.qualityMode === key
                            ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                            : 'border-line bg-inset text-ink-muted hover:text-ink-2'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Custom Mixing & Stem Routing Presets */}
              <div className="rounded-lg border border-line bg-well p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-ink-2">
                      Custom Mixing & Stem Routing Presets
                    </div>
                    <p className="text-[11px] text-ink-muted">
                      Save your current mastering profile + L/R stem panning for instant recall across tracks.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={presetNameInput}
                      onChange={(e) => setPresetNameInput(e.target.value)}
                      placeholder="Preset name (e.g. Bollywood Live)"
                      className="rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs text-ink w-52 focus:outline-none focus:border-amber-500"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const clean = presetNameInput.trim() || `Custom Preset ${customPresets.length + 1}`;
                        onSaveCustomPreset(clean);
                        setPresetNameInput('');
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
                    >
                      <BookmarkPlus className="w-3.5 h-3.5" />
                      Save Preset
                    </button>
                  </div>
                </div>

                {customPresets.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-2 border-t border-line">
                    {customPresets.map((cp) => (
                      <div
                        key={cp.id}
                        className="rounded-md border border-line bg-surface px-3 py-2 flex items-center justify-between gap-2"
                      >
                        <button
                          type="button"
                          onClick={() => onApplyCustomPreset(cp)}
                          className="text-left min-w-0 flex-1 cursor-pointer"
                        >
                          <div className="text-xs font-medium text-ink truncate hover:text-amber-800 dark:text-amber-300">
                            {cp.name}
                          </div>
                          <div className="text-[10px] font-mono text-ink-soft">
                            {MODE_DESCRIPTIONS[cp.profile.mode]?.name} · {cp.stemRouting.length} stems
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteCustomPreset(cp.id)}
                          aria-label={`Delete preset ${cp.name}`}
                          className="p-1 text-ink-soft hover:text-rose-700 dark:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

interface StudioSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  hint: string;
  formatVal?: (val: number) => string;
  onChange: (val: number) => void;
}

const StudioSlider: React.FC<StudioSliderProps> = ({
  label,
  value,
  min,
  max,
  step,
  unit,
  hint,
  formatVal,
  onChange,
}) => {
  return (
    <div className="rounded-lg border border-line bg-well p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-2">{label}</span>
        <span className="text-xs font-mono text-amber-700 dark:text-amber-400 tabular-nums">
          {formatVal ? formatVal(value) : `${value}${unit}`}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number.parseFloat(e.target.value))}
        className="studio-slider w-full"
      />
      <div className="text-[11px] text-ink-soft">{hint}</div>
    </div>
  );
};

interface ToggleOptionProps {
  title: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children?: React.ReactNode;
}

const ToggleOption: React.FC<ToggleOptionProps> = ({
  title,
  description,
  checked,
  onChange,
  children,
}) => {
  return (
    <div className="rounded-lg border border-line bg-well p-4 flex flex-col justify-between">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-ink-2">{title}</div>
          <p className="text-[11px] text-ink-muted mt-1 leading-relaxed">{description}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          onClick={() => onChange(!checked)}
          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors cursor-pointer ${
            checked ? 'bg-amber-500 border-amber-400' : 'bg-surface-elev border-line-strong'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 rounded-full bg-white transition-transform mt-px ${
              checked ? 'translate-x-4' : 'translate-x-0.5'
            }`}
          />
        </button>
      </div>
      {children}
    </div>
  );
};
