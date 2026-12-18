import React, { useRef, useState } from 'react';
import { AudioLines, Clock, FileAudio, Play, Upload } from 'lucide-react';
import type { HistoryProjectEntry, SampleTrackInfo } from '../types/audio';
import { MODE_DESCRIPTIONS } from '../types/audio';

interface DashboardViewProps {
  samples: SampleTrackInfo[];
  history: HistoryProjectEntry[];
  isLoadingAudio: boolean;
  onUploadFile: (file: File) => void;
  onLoadSample: (sampleId: string) => void;
  onSendToBatch: (files: File[]) => void;
  onClearHistory: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  samples,
  history,
  isLoadingAudio,
  onUploadFile,
  onLoadSample,
  onSendToBatch,
  onClearHistory,
}) => {
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 1) {
      onUploadFile(files[0]);
    } else if (files.length > 1) {
      onSendToBatch(files);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length === 1) {
      onUploadFile(files[0]);
    } else if (files.length > 1) {
      onSendToBatch(files);
    }
    e.target.value = '';
  };

  return (
    <div className="space-y-8">
      {/* Primary Upload & Dropzone Hero */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          className={`lg:col-span-7 rounded-xl border transition-colors p-8 flex flex-col justify-between ${
            dragOver
              ? 'border-amber-400 bg-amber-500/10'
              : 'border-slate-800 bg-[#121620]'
          }`}
        >
          <div className="space-y-3 max-w-xl">
            <p className="text-xs font-mono text-amber-400 tracking-wide">
              Mono to True Stereo Spatial Reconstruction
            </p>
            <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-slate-50 text-balance">
              Transform Mono Recordings into Balanced, Crystal-Clear Stereo
            </h1>
            <p className="text-sm text-slate-400 leading-relaxed">
              Upload any mono or dual-mono track for acoustic inspection, vocal-centered spatialization, spectral noise restoration, and EBU R128 mastering. Processes locally on your server without cloud audio storage.
            </p>
          </div>

          <div className="mt-8 pt-6 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-4">
            <div className="text-xs font-mono text-slate-400">
              MP3 · WAV · FLAC · AAC · M4A · OGG · WMA · AIFF · OPUS
            </div>
            <div className="flex items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".mp3,.wav,.flac,.aac,.m4a,.ogg,.wma,.aiff,.aif,.opus,audio/*"
                className="hidden"
                onChange={handleFileChange}
              />
              <button
                type="button"
                disabled={isLoadingAudio}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                {isLoadingAudio ? 'Analyzing Audio...' : 'Upload Audio Files'}
              </button>
            </div>
          </div>
        </div>

        {/* Studio Capabilities Overview */}
        <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#121620] p-6 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-100 mb-4">
              True Stereo vs. Dual-Mono Guarantee
            </h2>
            <div className="space-y-3.5 text-sm">
              <div className="pb-3 border-b border-slate-800/70">
                <div className="font-medium text-slate-200">Dual-Mono Detection</div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  Automatically measures L−R channel difference to distinguish fake two-channel dual-mono files from true stereo before spatialization.
                </p>
              </div>
              <div className="pb-3 border-b border-slate-800/70">
                <div className="font-medium text-slate-200">5 Spatial Conversion Modes</div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  Natural, AI Intelligent, Studio Wide, Cinematic, and Music Production engines using complementary all-pass dispersion and mono sub-bass locking.
                </p>
              </div>
              <div>
                <div className="font-medium text-slate-200">Non-Destructive Restoration</div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  FFT broadband denoise, 50/60 Hz hum notches, de-click, 10-band EQ, and -1.0 dBTP true-peak limiting without claiming to invent absent frequencies.
                </p>
              </div>
            </div>
          </div>
          <div className="mt-5 pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs font-mono text-slate-400">
            <span>Output Sample Rates</span>
            <span className="text-slate-200">44.1 · 48 · 88.2 · 96 kHz</span>
          </div>
        </div>
      </section>

      {/* Built-in Mono Test Library */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">Built-In Mono Test Library</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Load authentic mono test recordings synthesized by the studio engine to audition restoration and stereo modes immediately.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          {samples.map((sample) => (
            <button
              key={sample.id}
              type="button"
              disabled={isLoadingAudio}
              onClick={() => onLoadSample(sample.id)}
              className="text-left rounded-lg border border-slate-800 bg-[#121620] hover:border-amber-500/60 hover:bg-[#161B28] p-4 transition-colors flex flex-col justify-between gap-3 cursor-pointer disabled:opacity-50"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                  <span className="truncate">{sample.category}</span>
                  <span className="shrink-0">{sample.durationHint}</span>
                </div>
                <div className="text-sm font-semibold text-slate-100 leading-snug">
                  {sample.title}
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {sample.description}
                </p>
              </div>
              <div className="flex items-center gap-1.5 text-xs font-medium text-amber-400 pt-2 border-t border-slate-800/70">
                <Play className="w-3.5 h-3.5" />
                <span>Load in Studio</span>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Recent Processing History */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-slate-400" />
            <h2 className="text-lg font-semibold text-slate-100">Recent Projects & Processing History</h2>
          </div>
          {history.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              className="text-xs text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
            >
              Clear History
            </button>
          )}
        </div>

        {history.length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-[#121620] p-8 text-center">
            <FileAudio className="w-6 h-6 text-slate-500 mx-auto mb-2" />
            <p className="text-sm text-slate-300 font-medium">No exported projects recorded yet</p>
            <p className="text-xs text-slate-500 mt-1">
              Load an audio file or sample track above, tune your stereo profile, and export to log history here.
            </p>
          </div>
        ) : (
          <div className="rounded-lg border border-slate-800 bg-[#121620] overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400 font-mono">
                  <th className="py-2.5 px-4 font-medium">File Name</th>
                  <th className="py-2.5 px-4 font-medium">Source</th>
                  <th className="py-2.5 px-4 font-medium">Conversion Mode</th>
                  <th className="py-2.5 px-4 font-medium">Output</th>
                  <th className="py-2.5 px-4 font-medium text-right">Target LUFS</th>
                  <th className="py-2.5 px-4 font-medium text-right">Duration</th>
                  <th className="py-2.5 px-4 font-medium text-right">Exported</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {history.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-2.5 px-4 font-medium text-slate-200 flex items-center gap-2">
                      <AudioLines className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span className="truncate max-w-xs">{entry.fileName}</span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-400">{entry.channelsBefore}</td>
                    <td className="py-2.5 px-4 text-slate-300">
                      {MODE_DESCRIPTIONS[entry.mode]?.name ?? entry.mode}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-300">
                      {entry.outputFormat.toUpperCase()} · {(entry.sampleRate / 1000).toFixed(1)} kHz
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-300 text-right tabular-nums">
                      {entry.lufsTarget} LUFS
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-400 text-right tabular-nums">
                      {entry.duration.toFixed(1)}s
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-400 text-right tabular-nums">
                      {new Date(entry.processedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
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
