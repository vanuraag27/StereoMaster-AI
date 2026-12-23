import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  Download,
  Edit3,
  FolderUp,
  Headphones,
  Layers,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Users,
} from 'lucide-react';
import type { ChannelMonitorMode, WebAudioStudioEngine } from '../audio/webAudioEngine';
import type {
  AiModelOption,
  StemChannel,
  StemId,
  VocalRoutingAnalysis,
  VocalRoutingConfig,
  VocalRoutingMode,
} from '../types/audio';
import { BOLLYWOOD_DEFAULT_ROUTING } from '../types/audio';
import { fetchJson } from '../utils/api';

interface StemMixerAndStageProps {
  fileId: string;
  duration?: number;
  currentTime?: number;
  onSeek?: (sec: number) => void;
  stems: StemChannel[];
  selectedModelId: string;
  isSeparating: boolean;
  separationStepLabel: string;
  vocalRoutingConfig: VocalRoutingConfig;
  vocalRoutingAnalysis: VocalRoutingAnalysis | null;
  isUpdatingVocalRouting: boolean;
  isPlaying: boolean;
  monitorMode: ChannelMonitorMode;
  engine: WebAudioStudioEngine;
  onSelectModel: (modelId: string) => void;
  onRunSeparation: (modelId?: string) => void;
  onChangeVocalRouting: (patch: Partial<VocalRoutingConfig>) => void;
  onStemReplaced?: (stemId: StemId) => void;
  onChangeStems: (next: StemChannel[]) => void;
  onChangeMonitorMode: (mode: ChannelMonitorMode) => void;
  onExportSingleStem: (stemId: StemId) => void;
}

const PAN_ZONES = [
  { label: 'Extreme L', pan: -100 },
  { label: 'Left', pan: -66 },
  { label: 'Left Ctr', pan: -33 },
  { label: 'Centre', pan: 0 },
  { label: 'Right Ctr', pan: 33 },
  { label: 'Right', pan: 66 },
  { label: 'Extreme R', pan: 100 },
];

function computeChannelContrib(pan: number): { leftPct: number; rightPct: number } {
  const norm = Math.max(-1, Math.min(1, pan / 100));
  const angle = ((norm + 1) * Math.PI) / 4;
  const l = Math.cos(angle);
  const r = Math.sin(angle);
  const sum = l + r || 1;
  return {
    leftPct: Math.round((l / sum) * 100),
    rightPct: Math.round((r / sum) * 100),
  };
}

function formatCueTime(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${mins}:${String(whole).padStart(2, '0')}.${tenths}`;
}

function formatRangeShort(sec: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export const StemMixerAndStage: React.FC<StemMixerAndStageProps> = ({
  fileId,
  duration,
  currentTime = 0,
  onSeek,
  stems,
  selectedModelId,
  isSeparating,
  separationStepLabel,
  vocalRoutingConfig,
  vocalRoutingAnalysis,
  isUpdatingVocalRouting,
  isPlaying,
  monitorMode,
  engine,
  onSelectModel,
  onRunSeparation,
  onChangeVocalRouting,
  onStemReplaced,
  onChangeStems,
  onChangeMonitorMode,
  onExportSingleStem,
}) => {
  const [models, setModels] = useState<AiModelOption[]>([]);
  const [hardware, setHardware] = useState<{ cpu: boolean; cudaGpu: boolean }>({
    cpu: true,
    cudaGpu: false,
  });
  const [expandedFxStem, setExpandedFxStem] = useState<StemId | null>(null);
  const [editingStemName, setEditingStemName] = useState<StemId | null>(null);
  const [stemLevels, setStemLevels] = useState<Partial<Record<StemId, number>>>({});
  const [draggingStem, setDraggingStem] = useState<StemId | null>(null);
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const [showPlanTable, setShowPlanTable] = useState(false);
  const [planTab, setPlanTab] = useState<'vocals' | 'instruments'>('vocals');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const replaceTargetRef = useRef<StemId | null>(null);

  useEffect(() => {
    fetchJson<{ models: AiModelOption[]; hardware: { cpu: boolean; cudaGpu: boolean } }>('/api/models')
      .then((data) => {
        setModels(data.models || []);
        if (data.hardware) setHardware(data.hardware);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isPlaying) return;
    const id = window.setInterval(() => {
      const tel = engine.getTelemetry();
      if (tel?.stemLevels) {
        setStemLevels({ ...tel.stemLevels });
      }
    }, 80);
    return () => window.clearInterval(id);
  }, [isPlaying, engine]);

  const updateStem = (id: StemId, patch: Partial<StemChannel>) => {
    onChangeStems(stems.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const resetBollywoodRouting = () => {
    const width = Math.max(0, Math.min(100, Math.round(vocalRoutingConfig.separationWidth)));
    onChangeStems(
      stems.map((s) => {
        const def = BOLLYWOOD_DEFAULT_ROUTING[s.id];
        const pan =
          s.id === 'vocalist_1'
            ? vocalRoutingConfig.swapLeftRight
              ? width
              : -width
            : s.id === 'vocalist_2'
            ? vocalRoutingConfig.swapLeftRight
              ? -width
              : width
            : def.pan;
        return {
          ...s,
          pan,
          stereoWidth: def.width,
          volume: s.detected || s.role === 'vocal' ? 100 : 75,
          gainDb: 0,
          mute: false,
          solo: false,
          phaseInvert: false,
        };
      })
    );
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingStem || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const pan = Math.round(ratio * 200 - 100);
    updateStem(draggingStem, { pan });
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingStem) {
      setDraggingStem(null);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleReplaceStemFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = replaceTargetRef.current;
    e.target.value = '';
    if (!file || !targetId) return;

    const form = new FormData();
    form.append('stemAudio', file);
    setReplaceError(null);
    try {
      const data = await fetchJson<{ ok: boolean; stemId: string; audioUrl: string }>(
        `/api/stems/${fileId}/${targetId}/replace`,
        {
          method: 'POST',
          body: form,
        }
      );
      const updated = stems.map((s) =>
        s.id === targetId
          ? {
              ...s,
              audioUrl: data.audioUrl,
              replaced: true,
              confidence: 100,
              detected: true,
              confidenceNote: 'Manually imported stem replacement',
            }
          : s
      );
      onChangeStems(updated);
      const changed = updated.find((s) => s.id === targetId);
      if (changed) {
        await engine.reloadSingleStem(changed);
      }
      onStemReplaced?.(targetId);
    } catch (err) {
      setReplaceError((err as Error).message || 'Could not replace stem audio.');
    }
  };

  return (
    <div className="space-y-6">
      {/* AI Model Selector & 12-Step Separation Launcher */}
      <div className="rounded-lg border border-line bg-well p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-amber-700 dark:text-amber-400" />
              <h3 className="text-sm font-semibold text-ink">
                AI Source Separation & Instrument Stem Engine
              </h3>
            </div>
            <p className="text-xs text-ink-muted mt-0.5">
              Separates vocals, tabla, drum kit, bass, acoustic/electric guitars, piano, flute, violin, and accompaniment into independent mixable channels.
            </p>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-1.5 text-[11px] font-mono text-ink-muted">
              <Cpu className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400" />
              <span>{hardware.cudaGpu ? 'NVIDIA CUDA GPU Ready' : 'CPU Local Inference'}</span>
            </div>

            <button
              type="button"
              disabled={isSeparating}
              onClick={() => onRunSeparation(selectedModelId)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-semibold text-xs shadow-sm transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {isSeparating
                ? separationStepLabel
                : stems.length > 0
                ? 'Re-Run Stem Separation'
                : 'Separate Into Instrument Stems'}
            </button>
          </div>
        </div>

        {/* Local Model Directory Selector */}
        {models.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-line">
            {models.map((m) => {
              const selected = selectedModelId === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onSelectModel(m.id)}
                  className={`text-left rounded-lg border p-3 transition-colors cursor-pointer ${
                    selected
                      ? 'border-amber-500 bg-amber-500/10'
                      : 'border-line bg-surface hover:border-line-strong'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span className="text-amber-700 dark:text-amber-400">{m.version}</span>
                    <span className={m.availableLocally ? 'text-emerald-700 dark:text-emerald-400' : 'text-ink-muted'}>
                      {m.availableLocally ? 'Available Locally' : 'Desktop Package'}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-ink mt-1">{m.name}</div>
                  <div className="text-[11px] text-ink-muted mt-0.5">{m.architecture}</div>
                  <div className="text-[11px] text-ink-soft mt-1">{m.statusNote}</div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {stems.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line-strong bg-well p-8 text-center space-y-2">
          <p className="text-sm font-medium text-ink-2">
            Click "Separate Into Instrument Stems" above to isolate vocals and instruments
          </p>
          <p className="text-xs text-ink-muted max-w-lg mx-auto">
            Once separated, stems are cached locally so panning, volume, EQ, and L/R routing adjustments audition instantaneously without re-processing audio.
          </p>
        </div>
      ) : (
        <>
          {/* Auto Solo / Duet Vocal Routing Panel */}
          {(() => {
            const duetActive =
              vocalRoutingConfig.mode === 'duet' ||
              (vocalRoutingConfig.mode === 'auto' &&
                vocalRoutingAnalysis?.detectedType === 'duet');
            const conf = vocalRoutingAnalysis?.confidence ?? 0;
            const v1Side = vocalRoutingConfig.swapLeftRight ? 'R' : 'L';
            const v2Side = vocalRoutingConfig.swapLeftRight ? 'L' : 'R';
            return (
              <div className="rounded-lg border border-line bg-well p-4 space-y-3.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Users className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                      <h3 className="text-xs font-semibold text-ink">
                        Auto Solo / Duet Vocal Routing
                      </h3>
                      <span
                        className={`text-[11px] font-mono ${
                          duetActive ? 'text-emerald-700 dark:text-emerald-400' : 'text-sky-700 dark:text-sky-400'
                        }`}
                      >
                        {duetActive
                          ? `Active: Duet Split (V1 ${v1Side} · V2 ${v2Side})`
                          : 'Active: Solo Centered (Both Channels)'}
                      </span>
                    </div>
                    <p className="text-[11px] text-ink-muted">
                      {vocalRoutingAnalysis
                        ? `Detected: ${
                            vocalRoutingAnalysis.detectedType === 'duet' ? 'Duet (2 voices)' : 'Solo (1 voice)'
                          } · ${vocalRoutingAnalysis.method}`
                        : 'Analyzing vocal pitch and register separation...'}
                    </p>
                  </div>

                  {vocalRoutingAnalysis && (
                    <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums flex-wrap">
                      <span className="text-ink-muted">
                        V1 ~{vocalRoutingAnalysis.vocalist1Hz} Hz · V2 ~{vocalRoutingAnalysis.vocalist2Hz} Hz
                      </span>
                      <span className="text-ink-soft">·</span>
                      <span className="text-ink-muted">
                        Overlap {vocalRoutingAnalysis.overlapPct}%
                      </span>
                      <span className="text-ink-soft">·</span>
                      <span
                        className={
                          conf >= 70
                            ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                            : conf >= 52
                            ? 'text-amber-700 dark:text-amber-400 font-semibold'
                            : 'text-rose-700 dark:text-rose-400 font-semibold'
                        }
                      >
                        {conf}% Confidence
                      </span>
                    </div>
                  )}
                </div>

                {/* Controls Grid */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center pt-2 border-t border-line">
                  {/* Auto / Solo / Duet Segmented Toggle */}
                  <div className="md:col-span-4 space-y-1">
                    <div className="text-[10px] font-mono text-ink-muted">Vocal Routing Mode</div>
                    <div className="grid grid-cols-3 p-0.5 rounded-lg bg-surface border border-line text-[11px]">
                      {(
                        [
                          ['auto', 'Auto'],
                          ['solo', 'Solo'],
                          ['duet', 'Duet'],
                        ] as Array<[VocalRoutingMode, string]>
                      ).map(([mKey, label]) => (
                        <button
                          key={mKey}
                          type="button"
                          onClick={() => onChangeVocalRouting({ mode: mKey })}
                          className={`py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                            vocalRoutingConfig.mode === mKey
                              ? 'bg-amber-500 text-slate-950 font-semibold'
                              : 'text-ink-2 hover:text-ink'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Adjustable L/R Separation Width */}
                  <div className="md:col-span-3 space-y-1">
                    <div className="flex justify-between text-[10px] font-mono text-ink-muted">
                      <span>L/R Separation Width</span>
                      <span className="text-amber-700 dark:text-amber-400 tabular-nums">
                        {duetActive ? `${vocalRoutingConfig.separationWidth}%` : '0% (Centre)'}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      disabled={!duetActive}
                      value={vocalRoutingConfig.separationWidth}
                      aria-label="Duet vocal L/R separation width"
                      onChange={(e) =>
                        onChangeVocalRouting({ separationWidth: Number(e.target.value) })
                      }
                      className="studio-slider w-full disabled:opacity-40"
                    />
                  </div>

                  {/* Swap L/R Button */}
                  <div className="md:col-span-2 flex flex-col justify-end pt-3 md:pt-4">
                    <button
                      type="button"
                      disabled={!duetActive}
                      onClick={() =>
                        onChangeVocalRouting({
                          swapLeftRight: !vocalRoutingConfig.swapLeftRight,
                        })
                      }
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-line-strong bg-surface hover:border-amber-500/60 text-[11px] font-medium text-ink-2 transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                      title="Swap Vocalist 1 and Vocalist 2 between Left and Right channels"
                    >
                      <ArrowLeftRight className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                      Swap L / R
                    </button>
                  </div>

                  {/* Safe Center-Blend Overlapping Lines Toggle */}
                  <div className="md:col-span-3 flex flex-col justify-end pt-1 md:pt-4">
                    <button
                      type="button"
                      disabled={isUpdatingVocalRouting}
                      onClick={() =>
                        onChangeVocalRouting({
                          centerBlendOverlaps: !vocalRoutingConfig.centerBlendOverlaps,
                        })
                      }
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                        vocalRoutingConfig.centerBlendOverlaps
                          ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                          : 'border-line-strong bg-surface text-ink-2 hover:border-emerald-500/50'
                      }`}
                      title="When both singers sing at the same time, blend overlapping lines safely to the center instead of hard spectral splitting"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      {isUpdatingVocalRouting
                        ? 'Updating Split...'
                        : vocalRoutingConfig.centerBlendOverlaps
                        ? 'Center-Blend Overlaps: ON'
                        : 'Center-Blend Overlaps: OFF'}
                    </button>
                  </div>
                </div>

                {/* Pre-Planned Song Routing Timeline & Timestamped Cue Map */}
                {vocalRoutingAnalysis && (() => {
                  const plan = vocalRoutingAnalysis.songPlan;
                  const totalDur = plan && plan.durationSec > 0 ? plan.durationSec : duration ?? 0;
                  const playheadPct =
                    totalDur > 0 ? Math.max(0, Math.min(100, (currentTime / totalDur) * 100)) : 0;
                  const vocalCueCount = plan
                    ? plan.vocalSegments.filter((s) => s.role !== 'instrumental').length
                    : 0;
                  const activeInstruments = plan
                    ? plan.instrumentSpans.filter((sp) => sp.activePct > 0)
                    : [];

                  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
                    if (!onSeek || totalDur <= 0) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                    onSeek(Number((ratio * totalDur).toFixed(2)));
                  };

                  const getCueRoleLabel = (role: 'v1' | 'v2' | 'both' | 'instrumental') => {
                    if (role === 'v1') return 'Vocalist 1';
                    if (role === 'v2') return 'Vocalist 2';
                    if (role === 'both') return 'Both (Overlap)';
                    return 'Instrumental';
                  };

                  const getCueChannelLabel = (role: 'v1' | 'v2' | 'both' | 'instrumental') => {
                    if (role === 'instrumental') return 'Wide (Instruments)';
                    if (role === 'both') {
                      return vocalRoutingConfig.centerBlendOverlaps ? 'Centre (L+R)' : 'Split (L+R)';
                    }
                    if (!duetActive) return 'Centre (L+R)';
                    if (role === 'v1') return vocalRoutingConfig.swapLeftRight ? 'Right (R)' : 'Left (L)';
                    return vocalRoutingConfig.swapLeftRight ? 'Left (L)' : 'Right (R)';
                  };

                  if (!plan && vocalRoutingAnalysis.timeline.length === 0) return null;

                  return (
                    <div className="space-y-2">
                      {plan && plan.vocalSegments.length > 0 ? (
                        <div
                          role={onSeek ? 'button' : undefined}
                          tabIndex={onSeek ? 0 : undefined}
                          onClick={handleTimelineClick}
                          onKeyDown={(e) => {
                            if (!onSeek || totalDur <= 0) return;
                            if (e.key === 'ArrowRight') onSeek(Math.min(totalDur, currentTime + 2));
                            else if (e.key === 'ArrowLeft') onSeek(Math.max(0, currentTime - 2));
                          }}
                          className={`relative h-3.5 w-full rounded bg-inset border border-line overflow-hidden flex ${
                            onSeek ? 'cursor-pointer' : ''
                          }`}
                          aria-label="Pre-planned vocal routing timeline (click to seek)"
                          title={onSeek ? 'Click anywhere to seek to that cue timestamp' : undefined}
                        >
                          {plan.vocalSegments.map((seg) => {
                            const widthPct = totalDur > 0 ? (seg.durationSec / totalDur) * 100 : 0;
                            if (widthPct <= 0) return null;
                            const bg =
                              seg.role === 'v1'
                                ? 'bg-emerald-500/80 hover:bg-emerald-400/90'
                                : seg.role === 'v2'
                                ? 'bg-sky-500/80 hover:bg-sky-400/90'
                                : seg.role === 'both'
                                ? 'bg-amber-400/85 hover:bg-amber-300/95'
                                : 'bg-surface-elev hover:bg-line';
                            const sideTag =
                              seg.role === 'instrumental'
                                ? 'Wide'
                                : seg.role === 'both'
                                ? 'C'
                                : !duetActive
                                ? 'C'
                                : seg.role === 'v1'
                                ? v1Side
                                : v2Side;
                            return (
                              <div
                                key={seg.id}
                                style={{ width: `${widthPct}%` }}
                                className={`h-full border-r border-surface/70 last:border-r-0 transition-colors ${bg}`}
                                title={`${formatCueTime(seg.startSec)}–${formatCueTime(seg.endSec)} · ${getCueRoleLabel(seg.role)} (${sideTag}) · ${seg.durationSec.toFixed(1)}s`}
                              />
                            );
                          })}
                          {totalDur > 0 && (
                            <div
                              style={{ left: `${playheadPct}%` }}
                              className="absolute top-0 bottom-0 w-0.5 bg-slate-900 dark:bg-white shadow-[0_0_4px_rgba(15,23,42,0.5)] dark:shadow-[0_0_4px_rgba(255,255,255,0.85)] pointer-events-none"
                            />
                          )}
                        </div>
                      ) : (
                        <div
                          className="h-2.5 w-full rounded bg-inset border border-line overflow-hidden flex"
                          aria-label="Detected vocal activity timeline"
                        >
                          {vocalRoutingAnalysis.timeline.map((bin, i) => (
                            <div
                              key={i}
                              className={`flex-1 h-full ${
                                bin === 'v1'
                                  ? 'bg-emerald-500/80'
                                  : bin === 'v2'
                                  ? 'bg-sky-500/80'
                                  : bin === 'both'
                                  ? 'bg-amber-400/85'
                                  : 'bg-transparent'
                              }`}
                            />
                          ))}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-ink-muted">
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2 h-2 rounded-xs bg-emerald-500/80 inline-block" />
                            V1 {vocalRoutingAnalysis.vocalist1SharePct}% ({duetActive ? v1Side : 'C'})
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2 h-2 rounded-xs bg-amber-400/85 inline-block" />
                            Overlap / Center {vocalRoutingAnalysis.overlapPct}%
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2 h-2 rounded-xs bg-sky-500/80 inline-block" />
                            V2 {vocalRoutingAnalysis.vocalist2SharePct}% ({duetActive ? v2Side : 'C'})
                          </span>
                          {plan && (
                            <span className="inline-flex items-center gap-1">
                              <span className="w-2 h-2 rounded-xs bg-slate-400 dark:bg-slate-400 dark:bg-slate-500 inline-block" />
                              Instrumental
                            </span>
                          )}
                        </div>
                        <span className="text-ink-soft tabular-nums">
                          {vocalRoutingAnalysis.pitchGapSemitones} st register span
                        </span>
                      </div>

                      {plan && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] border-t border-line">
                          <div className="flex items-center gap-1.5 text-ink-2 font-mono text-[10px] tabular-nums flex-wrap">
                            <Clock className="w-3 h-3 text-amber-700 dark:text-amber-400 shrink-0" />
                            <span className="text-ink-2 font-semibold">Pre-Planned Cue Map:</span>
                            <span>
                              {vocalCueCount} vocal {vocalCueCount === 1 ? 'cue' : 'cues'}
                            </span>
                            <span className="text-ink-soft">·</span>
                            <span>
                              {plan.plannedTransitions}{' '}
                              {plan.plannedTransitions === 1 ? 'transition' : 'transitions'}
                            </span>
                            <span className="text-ink-soft">·</span>
                            <span>
                              {plan.suppressedFlickers}{' '}
                              {plan.suppressedFlickers === 1 ? 'flicker' : 'flickers'} smoothed
                            </span>
                            <span className="text-ink-soft">·</span>
                            <span>{plan.crossfadeMs} ms cosine fade</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setShowPlanTable((prev) => !prev)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-line-strong bg-surface hover:border-amber-500/60 text-[10px] font-medium text-ink-2 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            {showPlanTable ? (
                              <>
                                <ChevronUp className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                                Hide Timestamps
                              </>
                            ) : (
                              <>
                                <ChevronDown className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                                View Timestamps
                              </>
                            )}
                          </button>
                        </div>
                      )}

                      {plan && showPlanTable && (
                        <div className="rounded-lg border border-line bg-surface overflow-hidden">
                          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-line bg-inset">
                            <div className="inline-flex items-center gap-1 text-[11px]">
                              <button
                                type="button"
                                onClick={() => setPlanTab('vocals')}
                                className={`px-2.5 py-1 rounded font-medium transition-colors cursor-pointer ${
                                  planTab === 'vocals'
                                    ? 'bg-surface-elev text-amber-700 dark:text-amber-400'
                                    : 'text-ink-muted hover:text-ink-2'
                                }`}
                              >
                                Vocalist Cues ({plan.vocalSegments.length})
                              </button>
                              <button
                                type="button"
                                onClick={() => setPlanTab('instruments')}
                                className={`px-2.5 py-1 rounded font-medium transition-colors cursor-pointer ${
                                  planTab === 'instruments'
                                    ? 'bg-surface-elev text-amber-700 dark:text-amber-400'
                                    : 'text-ink-muted hover:text-ink-2'
                                }`}
                              >
                                Instrument Durations ({activeInstruments.length})
                              </button>
                            </div>
                            {onSeek && (
                              <span className="text-[10px] text-ink-soft font-mono">
                                Click any row or range to jump
                              </span>
                            )}
                          </div>

                          <div className="max-h-52 overflow-y-auto">
                            {planTab === 'vocals' ? (
                              <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
                                <thead className="sticky top-0 bg-surface text-[10px] text-ink-muted border-b border-line">
                                  <tr>
                                    <th className="py-1.5 px-3 font-medium">Start – Stop</th>
                                    <th className="py-1.5 px-2 font-medium">Duration</th>
                                    <th className="py-1.5 px-2 font-medium">Role</th>
                                    <th className="py-1.5 px-2 font-medium">Channel</th>
                                    <th className="py-1.5 px-3 font-medium text-right">Avg Pitch</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-line">
                                  {plan.vocalSegments.map((seg, idx) => {
                                    const isLast = idx === plan.vocalSegments.length - 1;
                                    const isActive =
                                      currentTime >= seg.startSec &&
                                      (isLast ? currentTime <= seg.endSec : currentTime < seg.endSec);
                                    const dotColor =
                                      seg.role === 'v1'
                                        ? 'bg-emerald-500'
                                        : seg.role === 'v2'
                                        ? 'bg-sky-500'
                                        : seg.role === 'both'
                                        ? 'bg-amber-400'
                                        : 'bg-slate-400 dark:bg-slate-500';
                                    return (
                                      <tr
                                        key={seg.id}
                                        onClick={() => onSeek?.(seg.startSec)}
                                        className={`transition-colors ${
                                          onSeek ? 'cursor-pointer hover:bg-surface-elev' : ''
                                        } ${isActive ? 'bg-amber-500/10 text-ink' : 'text-ink-2'}`}
                                      >
                                        <td className="py-1.5 px-3 whitespace-nowrap">
                                          {formatCueTime(seg.startSec)} – {formatCueTime(seg.endSec)}
                                        </td>
                                        <td className="py-1.5 px-2 text-ink-muted whitespace-nowrap">
                                          {seg.durationSec.toFixed(1)}s
                                        </td>
                                        <td className="py-1.5 px-2 whitespace-nowrap font-sans">
                                          <span className="inline-flex items-center gap-1.5">
                                            <span className={`w-2 h-2 rounded-xs ${dotColor}`} />
                                            {getCueRoleLabel(seg.role)}
                                          </span>
                                        </td>
                                        <td className="py-1.5 px-2 whitespace-nowrap text-ink-2 font-sans">
                                          {getCueChannelLabel(seg.role)}
                                        </td>
                                        <td className="py-1.5 px-3 text-right text-ink-muted whitespace-nowrap">
                                          {seg.avgPitchHz > 0 ? `~${seg.avgPitchHz} Hz` : '—'}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            ) : activeInstruments.length === 0 ? (
                              <div className="p-4 text-[11px] text-ink-muted text-center">
                                Instrument duration spans are recorded when full-track stem separation runs.
                              </div>
                            ) : (
                              <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
                                <thead className="sticky top-0 bg-surface text-[10px] text-ink-muted border-b border-line">
                                  <tr>
                                    <th className="py-1.5 px-3 font-medium">Instrument</th>
                                    <th className="py-1.5 px-2 font-medium">Channel</th>
                                    <th className="py-1.5 px-2 font-medium">Active</th>
                                    <th className="py-1.5 px-3 font-medium">Timestamp Spans</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-line">
                                  {activeInstruments.map((span) => {
                                    const chLabel =
                                      span.targetChannel === 'left'
                                        ? 'Left'
                                        : span.targetChannel === 'right'
                                        ? 'Right'
                                        : 'Centre';
                                    const chColor =
                                      span.targetChannel === 'left'
                                        ? 'text-emerald-800 dark:text-emerald-300'
                                        : span.targetChannel === 'right'
                                        ? 'text-sky-800 dark:text-sky-300'
                                        : 'text-amber-800 dark:text-amber-300';
                                    return (
                                      <tr key={span.stemId} className="align-top text-ink-2">
                                        <td className="py-1.5 px-3 font-sans text-ink-2 whitespace-nowrap">
                                          {span.name}
                                        </td>
                                        <td className={`py-1.5 px-2 font-sans whitespace-nowrap ${chColor}`}>
                                          {chLabel}
                                        </td>
                                        <td className="py-1.5 px-2 text-ink-muted whitespace-nowrap">
                                          {span.activePct}% ({span.totalActiveSec.toFixed(1)}s)
                                        </td>
                                        <td className="py-1.5 px-3">
                                          <div className="flex flex-wrap gap-1">
                                            {span.ranges.map((r, rIdx) => (
                                              <button
                                                key={`${span.stemId}_${rIdx}`}
                                                type="button"
                                                disabled={!onSeek}
                                                onClick={() => onSeek?.(r.startSec)}
                                                className="px-1.5 py-0.5 rounded bg-surface-elev border border-line-strong hover:border-amber-500/60 text-[10px] text-ink-2 transition-colors cursor-pointer disabled:cursor-default"
                                                title={`Jump to ${formatCueTime(r.startSec)}`}
                                              >
                                                {formatRangeShort(r.startSec)}–{formatRangeShort(r.endSec)}
                                              </button>
                                            ))}
                                          </div>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            )}
                          </div>
                        </div>
                      )}

                      <p className="text-[11px] text-ink-muted leading-relaxed pt-0.5">
                        {vocalRoutingAnalysis.detectionNote}
                      </p>
                    </div>
                  );
                })()}
              </div>
            );
          })()}

          {/* Interactive Visual Stereo Field + L/R Channel Solo */}
          <div className="rounded-lg border border-line bg-well p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold text-ink-2">
                  Interactive Stereo Soundstage (Drag Instruments Between Left, Centre & Right)
                </h3>
                <p className="text-[11px] text-ink-muted mt-0.5">
                  Solo vocal and bass stay centered (both channels); in Duet mode, Vocalist 1 and Vocalist 2 split Left & Right while tabla/strings sit Left and guitars/flute/high drums sit Right.
                </p>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="inline-flex items-center p-0.5 rounded-lg bg-surface border border-line text-[11px]">
                  {(
                    [
                      ['left_solo', 'Left Channel Solo'],
                      ['both', 'Stereo L+R'],
                      ['right_solo', 'Right Channel Solo'],
                    ] as Array<[ChannelMonitorMode, string]>
                  ).map(([modeKey, label]) => (
                    <button
                      key={modeKey}
                      type="button"
                      onClick={() => onChangeMonitorMode(modeKey)}
                      className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                        monitorMode === modeKey
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'text-ink-2 hover:text-ink'
                      }`}
                    >
                      <Headphones className="w-3 h-3 inline mr-1" />
                      {label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={resetBollywoodRouting}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line-strong bg-surface hover:border-amber-500/60 text-[11px] text-ink-2 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset Auto Routing
                </button>
              </div>
            </div>

            {/* Draggable Stereo Soundstage */}
            <div
              ref={stageRef}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              className="relative h-56 rounded-lg border border-line bg-inset bg-[radial-gradient(ellipse_at_center,rgba(56,189,248,0.14),transparent_68%)] dark:bg-[radial-gradient(ellipse_at_center,rgba(56,189,248,0.11),transparent_68%)] overflow-hidden select-none"
            >
              {/* 7 Pan Zone Grid Lines */}
              <div className="absolute inset-0 grid grid-cols-7 pointer-events-none">
                {PAN_ZONES.map((z) => (
                  <div
                    key={z.label}
                    className="border-r border-line last:border-r-0 flex flex-col justify-between p-2"
                  >
                    <span className="text-[10px] font-mono text-ink-soft text-center">
                      {z.label}
                    </span>
                    <span className="text-[10px] font-mono text-ink-soft text-center tabular-nums">
                      {z.pan === 0 ? '0%' : z.pan < 0 ? `${Math.abs(z.pan)}% L` : `${z.pan}% R`}
                    </span>
                  </div>
                ))}
              </div>
              <div className="absolute left-1/2 top-0 bottom-0 w-px bg-amber-500/30 pointer-events-none" />

              {/* Draggable Instrument Nodes */}
              {stems.map((stem, idx) => {
                const leftPct = ((stem.pan + 100) / 200) * 100;
                const rowY = 30 + (idx % 4) * 34;
                const label = stem.customName || stem.name;
                return (
                  <button
                    key={stem.id}
                    type="button"
                    onPointerDown={(e) => {
                      setDraggingStem(stem.id);
                      stageRef.current?.setPointerCapture(e.pointerId);
                    }}
                    style={{
                      left: `clamp(4px, calc(${leftPct}% - 48px), calc(100% - 100px))`,
                      top: `${rowY}px`,
                    }}
                    className={`absolute w-[96px] px-2 py-1 rounded border text-[10px] font-medium truncate shadow-xs transition-shadow cursor-grab active:cursor-grabbing ${
                      stem.mute
                        ? 'border-line bg-inset/80 text-ink-soft'
                        : stem.id === 'vocalist_1'
                        ? 'border-emerald-500/70 bg-emerald-500/20 text-emerald-950 dark:text-emerald-100'
                        : stem.id === 'vocalist_2'
                        ? 'border-sky-500/70 bg-sky-500/20 text-sky-950 dark:text-sky-100'
                        : stem.role === 'vocal' || stem.role === 'bass'
                        ? 'border-amber-500/70 bg-amber-500/20 text-amber-950 dark:text-amber-100'
                        : stem.pan < -10
                        ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200'
                        : stem.pan > 10
                        ? 'border-sky-500/60 bg-sky-500/15 text-sky-900 dark:text-sky-200'
                        : 'border-violet-500/50 bg-violet-500/15 text-violet-900 dark:text-violet-200'
                    }`}
                    title={`${label} · Pan: ${stem.pan}% · Confidence: ${stem.confidence}%`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Independent Stem Mixer Channels */}
          <input
            ref={replaceInputRef}
            type="file"
            accept=".mp3,.wav,.flac,.aac,.m4a,.ogg"
            className="hidden"
            onChange={handleReplaceStemFile}
          />

          {replaceError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-900 dark:text-rose-200 flex items-center justify-between gap-3">
              <span>{replaceError}</span>
              <button
                type="button"
                onClick={() => setReplaceError(null)}
                className="text-rose-800 dark:text-rose-300 hover:text-ink cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="space-y-2.5">
            {stems.map((stem) => {
              const displayName = stem.customName || stem.name;
              const { leftPct, rightPct } = computeChannelContrib(stem.pan);
              const meterLevel = stemLevels[stem.id] ?? 0;
              const fxOpen = expandedFxStem === stem.id;

              return (
                <div
                  key={stem.id}
                  className="rounded-lg border border-line bg-well p-3.5 space-y-3"
                >
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-center">
                    {/* Stem Name, Confidence & Live Meter */}
                    <div className="lg:col-span-3 space-y-1">
                      <div className="flex items-center gap-2">
                        {editingStemName === stem.id ? (
                          <input
                            type="text"
                            autoFocus
                            defaultValue={displayName}
                            onBlur={(e) => {
                              updateStem(stem.id, { customName: e.target.value.trim() || stem.name });
                              setEditingStemName(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                updateStem(stem.id, {
                                  customName: (e.target as HTMLInputElement).value.trim() || stem.name,
                                });
                                setEditingStemName(null);
                              }
                            }}
                            className="bg-inset border border-amber-500 rounded px-2 py-0.5 text-xs text-ink w-36 focus:outline-none"
                          />
                        ) : (
                          <>
                            <span className="text-xs font-semibold text-ink">
                              {displayName}
                            </span>
                            <button
                              type="button"
                              onClick={() => setEditingStemName(stem.id)}
                              title="Rename stem"
                              className="text-ink-soft hover:text-ink-2 cursor-pointer"
                            >
                              <Edit3 className="w-3 h-3" />
                            </button>
                          </>
                        )}
                      </div>

                      {/* Honest Separation Confidence Indicator */}
                      <div className="flex items-center gap-2 text-[11px] font-mono">
                        <span
                          className={
                            stem.confidence >= 65
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : stem.confidence >= 35
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-rose-700 dark:text-rose-400'
                          }
                        >
                          {stem.confidence}% Conf.
                        </span>
                        {stem.confidence < 45 && (
                          <span
                            className="text-ink-muted flex items-center gap-1 truncate"
                            title={stem.confidenceNote}
                          >
                            <AlertTriangle className="w-3 h-3 text-amber-700 dark:text-amber-400 shrink-0" />
                            Low energy
                          </span>
                        )}
                      </div>

                      {/* Live Stem Level Meter */}
                      <div className="h-1.5 w-full rounded bg-inset overflow-hidden border border-line">
                        <div
                          className="h-full bg-gradient-to-r from-emerald-500 via-amber-400 to-rose-500 transition-[width] duration-75"
                          style={{ width: `${Math.round(meterLevel * 100)}%` }}
                        />
                      </div>
                    </div>

                    {/* Pan Control + L/R Channel Contribution */}
                    <div className="lg:col-span-4 space-y-1">
                      <div className="flex justify-between text-[11px] font-mono text-ink-muted">
                        <span>L {leftPct}%</span>
                        <span className="text-amber-700 dark:text-amber-400 tabular-nums">
                          {stem.pan === 0
                            ? 'Centre'
                            : stem.pan < 0
                            ? `${Math.abs(stem.pan)}% Left`
                            : `${stem.pan}% Right`}
                        </span>
                        <span>R {rightPct}%</span>
                      </div>
                      <input
                        type="range"
                        min={-100}
                        max={100}
                        step={1}
                        value={stem.pan}
                        aria-label={`${displayName} pan`}
                        onChange={(e) => updateStem(stem.id, { pan: Number(e.target.value) })}
                        className="studio-slider w-full"
                      />
                    </div>

                    {/* Volume Fader */}
                    <div className="lg:col-span-2 space-y-1">
                      <div className="flex justify-between text-[11px] font-mono text-ink-muted">
                        <span>Vol</span>
                        <span className="text-ink-2 tabular-nums">{stem.volume}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={150}
                        step={1}
                        value={stem.volume}
                        aria-label={`${displayName} volume`}
                        onChange={(e) => updateStem(stem.id, { volume: Number(e.target.value) })}
                        className="studio-slider w-full"
                      />
                    </div>

                    {/* Mute / Solo / Phase / FX / Replace / Export */}
                    <div className="lg:col-span-3 flex items-center justify-end gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => updateStem(stem.id, { mute: !stem.mute })}
                        className={`px-2 py-1 rounded text-[11px] font-mono border cursor-pointer ${
                          stem.mute
                            ? 'border-rose-500 bg-rose-500/20 text-rose-800 dark:text-rose-300'
                            : 'border-line-strong bg-inset text-ink-2'
                        }`}
                        title="Mute stem"
                      >
                        M
                      </button>
                      <button
                        type="button"
                        onClick={() => updateStem(stem.id, { solo: !stem.solo })}
                        className={`px-2 py-1 rounded text-[11px] font-mono border cursor-pointer ${
                          stem.solo
                            ? 'border-amber-500 bg-amber-500/20 text-amber-800 dark:text-amber-300'
                            : 'border-line-strong bg-inset text-ink-2'
                        }`}
                        title="Solo stem"
                      >
                        S
                      </button>
                      <button
                        type="button"
                        onClick={() => updateStem(stem.id, { phaseInvert: !stem.phaseInvert })}
                        className={`px-2 py-1 rounded text-[11px] font-mono border cursor-pointer ${
                          stem.phaseInvert
                            ? 'border-sky-500 bg-sky-500/20 text-sky-800 dark:text-sky-300'
                            : 'border-line-strong bg-inset text-ink-2'
                        }`}
                        title="Invert phase (Ø)"
                      >
                        Ø
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedFxStem(fxOpen ? null : stem.id)}
                        className={`px-2 py-1 rounded text-[11px] border inline-flex items-center gap-1 cursor-pointer ${
                          fxOpen
                            ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                            : 'border-line-strong bg-inset text-ink-2'
                        }`}
                        title="Per-stem EQ, Reverb, Delay, Gain, Width, Denoise"
                      >
                        <SlidersHorizontal className="w-3 h-3" />
                        FX
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          replaceTargetRef.current = stem.id;
                          replaceInputRef.current?.click();
                        }}
                        className="p-1.5 rounded border border-line-strong bg-inset text-ink-2 hover:border-sky-500/60 cursor-pointer"
                        title="Replace / Import custom stem audio"
                      >
                        <FolderUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onExportSingleStem(stem.id)}
                        className="p-1.5 rounded border border-line-strong bg-inset text-ink-2 hover:border-amber-500/60 cursor-pointer"
                        title="Export this stem individually"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Expandable Independent Per-Stem FX Strip */}
                  {fxOpen && (
                    <div className="pt-3 border-t border-line grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 text-[11px]">
                      <MiniFxSlider
                        label="Gain (dB)"
                        value={stem.gainDb}
                        min={-12}
                        max={12}
                        step={0.5}
                        unit="dB"
                        onChange={(v) => updateStem(stem.id, { gainDb: v })}
                      />
                      <MiniFxSlider
                        label="Width"
                        value={stem.stereoWidth}
                        min={0}
                        max={200}
                        step={1}
                        unit="%"
                        onChange={(v) => updateStem(stem.id, { stereoWidth: v })}
                      />
                      <MiniFxSlider
                        label="EQ Low"
                        value={stem.eqLowDb}
                        min={-12}
                        max={12}
                        step={0.5}
                        unit="dB"
                        onChange={(v) => updateStem(stem.id, { eqLowDb: v })}
                      />
                      <MiniFxSlider
                        label="EQ Mid"
                        value={stem.eqMidDb}
                        min={-12}
                        max={12}
                        step={0.5}
                        unit="dB"
                        onChange={(v) => updateStem(stem.id, { eqMidDb: v })}
                      />
                      <MiniFxSlider
                        label="EQ High"
                        value={stem.eqHighDb}
                        min={-12}
                        max={12}
                        step={0.5}
                        unit="dB"
                        onChange={(v) => updateStem(stem.id, { eqHighDb: v })}
                      />
                      <MiniFxSlider
                        label="Reverb"
                        value={stem.reverb}
                        min={0}
                        max={100}
                        step={1}
                        unit="%"
                        onChange={(v) => updateStem(stem.id, { reverb: v })}
                      />
                      <MiniFxSlider
                        label="Delay"
                        value={stem.delayMs}
                        min={0}
                        max={120}
                        step={1}
                        unit="ms"
                        onChange={(v) => updateStem(stem.id, { delayMs: v })}
                      />
                      <MiniFxSlider
                        label="Denoise"
                        value={stem.noiseReduction}
                        min={0}
                        max={100}
                        step={1}
                        unit="%"
                        onChange={(v) => updateStem(stem.id, { noiseReduction: v })}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};

const MiniFxSlider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step, unit, onChange }) => (
  <div className="rounded bg-surface border border-line p-2 space-y-1">
    <div className="flex justify-between font-mono text-[10px]">
      <span className="text-ink-muted">{label}</span>
      <span className="text-amber-700 dark:text-amber-400 tabular-nums">
        {value}
        {unit}
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="studio-slider w-full"
    />
  </div>
);
