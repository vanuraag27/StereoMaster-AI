import React, { useEffect, useRef, useState } from 'react';
import { AudioLines, BookOpen, Clock, FileAudio, Info, Play, Upload, X } from 'lucide-react';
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

const USER_MANUAL_STEPS: Array<{ title: string; points: string[] }> = [
  {
    title: '1. Load a Song',
    points: [
      'Click Load Audio in the top bar (or drag and drop a file onto the Dashboard) to upload a track.',
      'Supported formats: MP3, WAV, FLAC, AAC, M4A, OGG, WMA, AIFF, and OPUS.',
      'You can also open any track from the Built-In Mono Test Library below to try the studio right away.',
      'Selecting multiple files at once automatically sends them to the Batch Queue.',
    ],
  },
  {
    title: '2. Scan the Full Song & Separate Stems',
    points: [
      'When a track opens in the Studio, the app scans the full song before splitting channels—measuring vocalist start/stop times and instrument durations so voices stay smooth instead of jumping between left and right.',
      'Click Separate Into Instrument Stems to create independent channels for Vocals (or Vocalist 1 and Vocalist 2 in duets), Backing Vocals, Tabla, Drum Kit, Bass Guitar, Acoustic Guitar, Electric Guitar, Piano / Keyboard, Flute, Violin / Strings, and Background Instruments.',
    ],
  },
  {
    title: '3. Set Up Solo or Duet Vocal Routing',
    points: [
      'Auto / Solo / Duet Toggle: Leave on Auto to detect solo vocals (centered in both channels) or duets (each singer placed on their own side). Switch manually to Solo or Duet anytime.',
      'Confidence Readout: Shows how confident the detector is based on pitch separation and clarity.',
      'L/R Separation Width: Adjust how wide Vocalist 1 and Vocalist 2 sit in the stereo field.',
      'Swap L / R: Flip which vocalist plays on the left versus the right channel.',
      'Center-Blend Overlaps: When ON, lines where both vocalists sing together blend gently toward the center.',
    ],
  },
  {
    title: '4. Fine-Tune the Mix & Preview',
    points: [
      'Use the Studio mixer to adjust each stem’s volume, pan, stereo width, EQ, reverb, delay, noise reduction, enhancement, Mute, Solo, or Phase.',
      'Replace an individual stem with your own audio file, or click the download icon on any stem to export it alone.',
      'Monitor Left, Right, or Both channels and adjust Master Volume while listening in real time.',
      'Save custom presets, or use the optional AI Mastering Advisor (if a Gemini API key is configured) for measurement-based suggestions. All core separation and mixing tools work without an API key.',
    ],
  },
  {
    title: '5. Convert Multiple Files in Bulk (Batch Queue)',
    points: [
      'Open the Batch Queue tab (or select multiple tracks via Load Audio).',
      'Choose your output format, sample rate, and filename suffix, apply them to the queue, and run batch conversion to process multiple mono tracks to stereo in sequence.',
    ],
  },
  {
    title: '6. Export Your Finished Stereo Audio',
    points: [
      'Click Quality & Export inside the Studio (or open the Export tab).',
      'Export the full Stereo Mix, Left Channel only, Right Channel only, or an individual Stem.',
      'Choose WAV (16-bit / 24-bit / 32-bit float), MP3 (192 / 256 / 320 kbps), or FLAC and your sample rate, then start the export and download your file.',
    ],
  },
  {
    title: '7. Save & Reopen Your Work (.aiss Projects)',
    points: [
      'Click Save Project (.aiss) to save your mixer settings, vocal routing choices, presets, and processing profile to a compact file.',
      'Click Open Project (.aiss) later to restore your session settings. Because hosted servers clear temporary uploaded and exported audio files when they restart, always download your finished exports and keep your .aiss files.',
    ],
  },
];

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
  const [showManual, setShowManual] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!showManual) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowManual(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showManual]);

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
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setShowManual(true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-700 bg-slate-900/70 hover:border-amber-500/60 hover:bg-slate-800/80 text-slate-200 font-medium text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <BookOpen className="w-4 h-4 text-amber-400" />
                How to Use
              </button>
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

      {/* How to Use User Manual Modal */}
      {showManual && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="how-to-use-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowManual(false);
          }}
        >
          <div className="w-full max-w-3xl max-h-[85vh] rounded-xl border border-slate-700 bg-[#121620] shadow-2xl flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-4 bg-[#0B0E14]/90 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
                  <BookOpen className="w-4 h-4 text-amber-400" />
                </div>
                <div className="min-w-0">
                  <h2 id="how-to-use-title" className="text-base font-semibold text-slate-50 truncate">
                    How to Use StereoMaster AI
                  </h2>
                  <p className="text-xs text-slate-400 truncate">
                    Quick user manual for mono-to-stereo conversion, duet routing, mixing, and export
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowManual(false)}
                aria-label="Close user manual"
                className="p-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="px-6 py-5 overflow-y-auto space-y-5 text-sm">
              <p className="text-xs text-slate-300 leading-relaxed">
                StereoMaster AI converts old mono or dual-mono songs into balanced stereo mixes, separates recordings into mixable instrument and vocal stems, and supports smooth solo or duet vocal routing—all right in your browser.
              </p>

              <div className="space-y-4">
                {USER_MANUAL_STEPS.map((section) => (
                  <div
                    key={section.title}
                    className="rounded-lg border border-slate-800 bg-[#0B0E14]/60 p-4 space-y-2"
                  >
                    <h3 className="text-sm font-semibold text-amber-400">{section.title}</h3>
                    <ul className="space-y-1.5 list-disc list-inside text-xs text-slate-300 leading-relaxed">
                      {section.points.map((point) => (
                        <li key={point}>{point}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>

              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 flex items-start gap-3">
                <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-amber-300">Good to Know</div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Mono-to-stereo separation and duet splitting are acoustic estimates, not the original separate studio multitrack tapes. On dense or vintage recordings, light instrument bleed or slight handoff shifts on fast overlapping entrances can still occur.
                  </p>
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-3.5 border-t border-slate-800 bg-[#0B0E14]/90 flex items-center justify-end gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setShowManual(false)}
                className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
              >
                Got It
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
