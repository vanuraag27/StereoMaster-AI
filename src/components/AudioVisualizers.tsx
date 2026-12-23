import React, { useEffect, useRef, useState } from 'react';
import type { LiveTelemetry, WebAudioStudioEngine } from '../audio/webAudioEngine';
import type { AudioAnalysis, ProcessingProfile } from '../types/audio';

function useIsDarkTheme(): boolean {
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : true
  );

  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setIsDark(root.classList.contains('dark'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  return isDark;
}

interface DualWaveformProps {
  analysis: AudioAnalysis;
  engine: WebAudioStudioEngine;
  profile: ProcessingProfile;
  isPlaying: boolean;
  bypassOriginal: boolean;
  loopEnabled: boolean;
  loopStart: number;
  loopEnd: number;
  onSeek: (sec: number) => void;
  onLoopChange: (start: number, end: number) => void;
}

export const DualWaveformDisplay: React.FC<DualWaveformProps> = ({
  analysis,
  engine,
  isPlaying,
  bypassOriginal,
  loopEnabled,
  loopStart,
  loopEnd,
  onSeek,
  onLoopChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragStartSecRef = useRef<number | null>(null);
  const isDark = useIsDarkTheme();

  useEffect(() => {
    let rafId = 0;

    const draw = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      if (canvas.width !== Math.floor(rect.width * dpr) || canvas.height !== Math.floor(rect.height * dpr)) {
        canvas.width = Math.floor(rect.width * dpr);
        canvas.height = Math.floor(rect.height * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Background
      ctx.fillStyle = isDark ? '#0B1120' : '#F8FAFF';
      ctx.fillRect(0, 0, w, h);

      const midTop = h * 0.25;
      const midBot = h * 0.75;
      const ampScale = h * 0.21;

      // Subtle center divider & zero-crossing baselines
      ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(71, 85, 105, 0.2)';
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.moveTo(0, h * 0.5);
      ctx.lineTo(w, h * 0.5);
      ctx.stroke();

      ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(71, 85, 105, 0.1)';
      ctx.beginPath();
      ctx.moveTo(0, midTop);
      ctx.lineTo(w, midTop);
      ctx.moveTo(0, midBot);
      ctx.lineTo(w, midBot);
      ctx.stroke();

      // Loop selection region
      const duration = Math.max(0.01, analysis.duration);
      if (loopEnabled && loopEnd > loopStart) {
        const x1 = (loopStart / duration) * w;
        const x2 = (loopEnd / duration) * w;
        ctx.fillStyle = isDark ? 'rgba(245, 158, 11, 0.13)' : 'rgba(245, 158, 11, 0.16)';
        ctx.fillRect(x1, 0, x2 - x1, h);
        ctx.strokeStyle = isDark ? 'rgba(245, 158, 11, 0.65)' : 'rgba(217, 119, 6, 0.75)';
        ctx.lineWidth = dpr;
        ctx.beginPath();
        ctx.moveTo(x1, 0);
        ctx.lineTo(x1, h);
        ctx.moveTo(x2, 0);
        ctx.lineTo(x2, h);
        ctx.stroke();
      }

      // Draw L & R waveform bars
      const leftPeaks = analysis.waveformPeaks.left;
      const rightPeaks = analysis.waveformPeaks.right;
      const count = leftPeaks.length;
      const barWidth = Math.max(1.5 * dpr, w / count - 1 * dpr);

      const currentTime = engine.getCurrentTime();
      const playheadX = (currentTime / duration) * w;

      for (let i = 0; i < count; i++) {
        const x = (i / count) * w;
        const pL = Math.max(0.02, leftPeaks[i] ?? 0.02);
        const pR = Math.max(0.02, rightPeaks[i] ?? pL);
        const isPassed = x <= playheadX;

        // Left channel (top — warm amber / orange)
        const hL = pL * ampScale;
        ctx.fillStyle = bypassOriginal
          ? isPassed
            ? isDark ? '#94A3B8' : '#475569'
            : isDark ? '#475569' : '#94A3B8'
          : isPassed
          ? isDark ? '#F59E0B' : '#D97706'
          : isDark ? 'rgba(245, 158, 11, 0.45)' : 'rgba(245, 158, 11, 0.52)';
        ctx.fillRect(x, midTop - hL, barWidth, hL * 2);

        // Right channel (bottom — electric sky / cyan)
        const hR = pR * ampScale;
        ctx.fillStyle = bypassOriginal
          ? isPassed
            ? isDark ? '#94A3B8' : '#475569'
            : isDark ? '#475569' : '#94A3B8'
          : isPassed
          ? isDark ? '#38BDF8' : '#0284C7'
          : isDark ? 'rgba(56, 189, 248, 0.45)' : 'rgba(14, 165, 233, 0.48)';
        ctx.fillRect(x, midBot - hR, barWidth, hR * 2);
      }

      // Channel labels inside canvas
      ctx.font = `600 ${11 * dpr}px "JetBrains Mono", monospace`;
      ctx.fillStyle = isDark ? 'rgba(226, 232, 240, 0.72)' : 'rgba(15, 23, 42, 0.72)';
      ctx.fillText('L', 8 * dpr, 16 * dpr);
      ctx.fillText('R', 8 * dpr, h * 0.5 + 16 * dpr);

      // Playhead line
      ctx.strokeStyle = isDark ? '#F8FAFC' : '#0F172A';
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.moveTo(playheadX, 0);
      ctx.lineTo(playheadX, h);
      ctx.stroke();

      if (isPlaying) {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();
    if (isPlaying) {
      rafId = requestAnimationFrame(draw);
    }
    return () => cancelAnimationFrame(rafId);
  }, [analysis, engine, isPlaying, bypassOriginal, loopEnabled, loopStart, loopEnd, isDark]);

  const pointerToSec = (clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas) return 0;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * analysis.duration;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sec = pointerToSec(e.clientX);
    dragStartSecRef.current = sec;
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging || dragStartSecRef.current === null) return;
    const cur = pointerToSec(e.clientX);
    const diff = Math.abs(cur - dragStartSecRef.current);
    if (diff > 0.15) {
      onLoopChange(Math.min(dragStartSecRef.current, cur), Math.max(dragStartSecRef.current, cur));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging || dragStartSecRef.current === null) return;
    const end = pointerToSec(e.clientX);
    if (Math.abs(end - dragStartSecRef.current) <= 0.15) {
      onSeek(end);
    }
    setDragging(false);
    dragStartSecRef.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  return (
    <div className="relative w-full h-44 rounded-lg border border-line overflow-hidden bg-well">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        className="w-full h-full cursor-crosshair block"
        aria-label="Dual channel audio waveform editor. Click to seek or drag to select loop region."
      />
      <div className="pointer-events-none absolute top-2 right-3 text-[11px] font-mono text-ink-muted">
        Click to seek · Drag to select loop
      </div>
    </div>
  );
};

interface AnalyzersPanelProps {
  engine: WebAudioStudioEngine;
  isPlaying: boolean;
  bypassOriginal: boolean;
}

export const AnalyzersPanel: React.FC<AnalyzersPanelProps> = ({
  engine,
  isPlaying,
  bypassOriginal,
}) => {
  const specCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const vecCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDark = useIsDarkTheme();
  const [readout, setReadout] = useState<{
    leftPeakDb: number;
    rightPeakDb: number;
    correlation: number;
    widthEst: number;
    clipping: boolean;
  }>({
    leftPeakDb: -72,
    rightPeakDb: -72,
    correlation: 1,
    widthEst: 0,
    clipping: false,
  });

  useEffect(() => {
    let rafId = 0;
    let frameTick = 0;

    const renderFrame = () => {
      const telemetry: LiveTelemetry | null = engine.getTelemetry();
      drawSpectrum(specCanvasRef.current, telemetry, bypassOriginal, isDark);
      drawVectorscope(vecCanvasRef.current, telemetry, bypassOriginal, isDark);

      frameTick++;
      if (telemetry && frameTick % 4 === 0) {
        setReadout({
          leftPeakDb: telemetry.leftPeakDb,
          rightPeakDb: telemetry.rightPeakDb,
          correlation: telemetry.correlation,
          widthEst: telemetry.stereoWidthEstimate,
          clipping: telemetry.clipping,
        });
      }

      if (isPlaying) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    renderFrame();
    if (isPlaying) {
      rafId = requestAnimationFrame(renderFrame);
    }
    return () => cancelAnimationFrame(rafId);
  }, [engine, isPlaying, bypassOriginal, isDark]);

  const dbToPct = (db: number) => Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  const corrPct = ((readout.correlation + 1) / 2) * 100;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Frequency Spectrum Analyzer */}
      <div className="studio-card lg:col-span-7 bg-surface border border-line rounded-xl p-3.5">
        <div className="flex items-center justify-between mb-2.5">
          <h3 className="text-xs font-semibold tracking-wide text-ink">
            Real-Time Frequency Spectrum (20 Hz – 20 kHz)
          </h3>
          <div className="flex items-center gap-3 text-[11px] font-mono text-ink-muted">
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-0.5 bg-slate-500" />
              Original
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-0.5 bg-amber-500" />
              Active Output
            </span>
          </div>
        </div>
        <div className="h-44 w-full rounded-lg bg-well border border-line overflow-hidden">
          <canvas ref={specCanvasRef} className="w-full h-full block" />
        </div>
      </div>

      {/* Stereo Vectorscope & L/R Correlation Meters */}
      <div className="studio-card lg:col-span-5 bg-surface border border-line rounded-xl p-3.5 flex flex-col justify-between">
        <div className="flex items-center justify-between mb-2.5">
          <h3 className="text-xs font-semibold tracking-wide text-ink">
            Stereo Vectorscope & Phase Meter
          </h3>
          <span className="text-[11px] font-mono text-sky-700 dark:text-sky-400 tabular-nums">
            Width ~{readout.widthEst}%
          </span>
        </div>

        <div className="grid grid-cols-12 gap-3 items-stretch flex-1">
          <div className="col-span-6 h-44 rounded-lg bg-well border border-line overflow-hidden">
            <canvas ref={vecCanvasRef} className="w-full h-full block" />
          </div>

          <div className="col-span-6 flex flex-col justify-between py-1">
            {/* L/R Peak Meters */}
            <div className="space-y-2.5">
              <div>
                <div className="flex justify-between text-[11px] font-mono text-ink-muted mb-1">
                  <span>Left Peak</span>
                  <span className="text-ink tabular-nums">
                    {readout.leftPeakDb <= -70 ? '-∞' : `${readout.leftPeakDb.toFixed(1)} dB`}
                  </span>
                </div>
                <div className="h-2 rounded-sm bg-inset overflow-hidden border border-line">
                  <div
                    className="h-full bg-gradient-to-r from-emerald-500 via-amber-400 to-rose-500 transition-[width] duration-75"
                    style={{ width: `${dbToPct(readout.leftPeakDb)}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-[11px] font-mono text-ink-muted mb-1">
                  <span>Right Peak</span>
                  <span className="text-ink tabular-nums">
                    {readout.rightPeakDb <= -70 ? '-∞' : `${readout.rightPeakDb.toFixed(1)} dB`}
                  </span>
                </div>
                <div className="h-2 rounded-sm bg-inset overflow-hidden border border-line">
                  <div
                    className="h-full bg-gradient-to-r from-emerald-500 via-sky-400 to-rose-500 transition-[width] duration-75"
                    style={{ width: `${dbToPct(readout.rightPeakDb)}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Phase Correlation Bar */}
            <div className="pt-2 border-t border-line">
              <div className="flex justify-between text-[11px] font-mono mb-1">
                <span className="text-ink-muted">Phase Corr.</span>
                <span
                  className={`tabular-nums font-semibold ${
                    readout.correlation < 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {readout.correlation >= 0 ? '+' : ''}
                  {readout.correlation.toFixed(2)}
                </span>
              </div>
              <div className="relative h-2.5 rounded-sm bg-inset border border-line">
                <div className="absolute left-1/2 top-0 bottom-0 w-px bg-line-strong" />
                <div
                  className={`absolute top-0.5 bottom-0.5 w-2 rounded-xs transition-[left] duration-75 ${
                    readout.correlation < 0 ? 'bg-rose-500' : 'bg-emerald-500'
                  }`}
                  style={{ left: `calc(${corrPct}% - 4px)` }}
                />
              </div>
              <div className="flex justify-between text-[10px] font-mono text-ink-soft mt-1">
                <span>-1 Out</span>
                <span>0 Wide</span>
                <span>+1 Mono</span>
              </div>
            </div>

            {/* Limiter / Clip indicator */}
            <div className="flex items-center justify-between text-[11px] font-mono pt-1">
              <span className="text-ink-muted">Peak Guard</span>
              <span
                className={
                  readout.clipping
                    ? 'text-rose-600 dark:text-rose-400 font-semibold'
                    : 'text-emerald-700 dark:text-emerald-400 font-semibold'
                }
              >
                {readout.clipping ? 'CLIP' : 'SAFE'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

function drawSpectrum(
  canvas: HTMLCanvasElement | null,
  telemetry: LiveTelemetry | null,
  bypassOriginal: boolean,
  isDark: boolean
) {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  if (canvas.width !== Math.floor(rect.width * dpr) || canvas.height !== Math.floor(rect.height * dpr)) {
    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(rect.height * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = isDark ? '#0B1120' : '#F8FAFF';
  ctx.fillRect(0, 0, w, h);

  // Frequency grid lines
  const gridFreqs = [60, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.1)' : 'rgba(71, 85, 105, 0.14)';
  ctx.lineWidth = dpr;
  ctx.font = `${10 * dpr}px "JetBrains Mono", monospace`;
  ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.6)' : 'rgba(71, 85, 105, 0.72)';

  for (const freq of gridFreqs) {
    const x = ((Math.log10(freq) - Math.log10(20)) / (Math.log10(20000) - Math.log10(20))) * w;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h - 16 * dpr);
    ctx.stroke();
    const label = freq >= 1000 ? `${freq / 1000}k` : `${freq}`;
    ctx.fillText(label, x + 2 * dpr, h - 4 * dpr);
  }

  if (!telemetry) return;

  const drawCurve = (bins: Uint8Array, strokeColor: string | CanvasGradient, fillColor?: string | CanvasGradient) => {
    const n = bins.length;
    ctx.beginPath();
    const plotH = h - 18 * dpr;
    for (let px = 0; px <= w; px += 2 * dpr) {
      const normX = px / w;
      const freq = 20 * Math.pow(1000, normX);
      const binIdx = Math.min(n - 1, Math.max(0, Math.round((freq / 22050) * n)));
      const val = bins[binIdx] / 255;
      const y = plotH - val * (plotH - 8 * dpr);
      if (px === 0) ctx.moveTo(px, y);
      else ctx.lineTo(px, y);
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.75 * dpr;
    ctx.stroke();

    if (fillColor) {
      ctx.lineTo(w, plotH);
      ctx.lineTo(0, plotH);
      ctx.closePath();
      ctx.fillStyle = fillColor;
      ctx.fill();
    }
  };

  drawCurve(telemetry.freqDry, isDark ? 'rgba(148, 163, 184, 0.45)' : 'rgba(100, 116, 139, 0.45)');

  if (bypassOriginal) {
    drawCurve(
      telemetry.freqMaster,
      isDark ? '#94A3B8' : '#475569',
      isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(71, 85, 105, 0.12)'
    );
  } else {
    const strokeGrad = ctx.createLinearGradient(0, 0, w, 0);
    strokeGrad.addColorStop(0, isDark ? '#F59E0B' : '#D97706');
    strokeGrad.addColorStop(0.5, isDark ? '#FB7185' : '#E11D48');
    strokeGrad.addColorStop(1, isDark ? '#38BDF8' : '#0284C7');

    const fillGrad = ctx.createLinearGradient(0, 0, w, 0);
    fillGrad.addColorStop(0, isDark ? 'rgba(245, 158, 11, 0.18)' : 'rgba(245, 158, 11, 0.2)');
    fillGrad.addColorStop(0.5, isDark ? 'rgba(244, 63, 94, 0.14)' : 'rgba(244, 63, 94, 0.14)');
    fillGrad.addColorStop(1, isDark ? 'rgba(56, 189, 248, 0.18)' : 'rgba(14, 165, 233, 0.18)');
    drawCurve(telemetry.freqMaster, strokeGrad, fillGrad);
  }
}

function drawVectorscope(
  canvas: HTMLCanvasElement | null,
  telemetry: LiveTelemetry | null,
  bypassOriginal: boolean,
  isDark: boolean
) {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  if (canvas.width !== Math.floor(rect.width * dpr) || canvas.height !== Math.floor(rect.height * dpr)) {
    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(rect.height * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = isDark ? 'rgba(11, 17, 32, 0.42)' : 'rgba(248, 250, 255, 0.55)';
  ctx.fillRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h / 2;
  const radius = Math.min(w, h) * 0.43;

  // Crosshair & L/R axes
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(71, 85, 105, 0.2)';
  ctx.lineWidth = dpr;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx, cy + radius);
  ctx.moveTo(cx - radius, cy);
  ctx.lineTo(cx + radius, cy);
  ctx.stroke();

  ctx.font = `600 ${9 * dpr}px "JetBrains Mono", monospace`;
  ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.65)' : 'rgba(71, 85, 105, 0.75)';
  ctx.fillText('M', cx - 3 * dpr, cy - radius - 3 * dpr);
  ctx.fillText('L', cx - radius * 0.78, cy - radius * 0.68);
  ctx.fillText('R', cx + radius * 0.68, cy - radius * 0.68);

  if (!telemetry) return;

  const { timeL, timeR } = telemetry;
  ctx.beginPath();
  for (let i = 0; i < timeL.length; i += 2) {
    const l = timeL[i];
    const r = timeR[i];
    // 45-degree rotated Lissajous: M = (L+R), S = (R-L)
    const side = (r - l) * 0.7071;
    const mid = (l + r) * 0.7071;
    const x = cx + side * radius * 1.15;
    const y = cy - mid * radius * 1.15;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = bypassOriginal
    ? isDark ? 'rgba(148, 163, 184, 0.85)' : 'rgba(71, 85, 105, 0.85)'
    : isDark ? 'rgba(56, 189, 248, 0.9)' : 'rgba(2, 132, 199, 0.9)';
  ctx.lineWidth = 1.4 * dpr;
  ctx.stroke();
}
