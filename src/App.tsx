import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Moon, Sun, Upload, X } from 'lucide-react';
import { type ChannelMonitorMode, WebAudioStudioEngine } from './audio/webAudioEngine';
import { BatchView } from './components/BatchView';
import { DashboardView } from './components/DashboardView';
import { ExportView } from './components/ExportView';
import { StudioWorkspace } from './components/StudioWorkspace';
import { fetchJson, uploadAudioFileWithChunking } from './utils/api';
import type {
  AudioAnalysis,
  BatchQueueItem,
  ExportConfig,
  HistoryProjectEntry,
  ProcessingProfile,
  SampleRateOption,
  SampleTrackInfo,
  SavedMixingPreset,
  StemChannel,
  StemId,
  StudioProjectFile,
  VocalRoutingAnalysis,
  VocalRoutingConfig,
} from './types/audio';
import { DEFAULT_PROFILE, DEFAULT_VOCAL_ROUTING } from './types/audio';

type AppView = 'dashboard' | 'studio' | 'batch' | 'export';

const HISTORY_STORAGE_KEY = 'stereomaster_history_v1';
const CUSTOM_PRESETS_KEY = 'ai_stereo_studio_custom_presets_v1';
const THEME_STORAGE_KEY = 'stereomaster_theme';
const SUPPORTED_RATES: SampleRateOption[] = [44100, 48000, 88200, 96000];
const MAX_PROJECT_FILE_BYTES = 20 * 1024 * 1024;
const AUDIO_FILE_EXTENSIONS = new Set([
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

function getFileExtension(fileName: string): string {
  const dotIdx = fileName.lastIndexOf('.');
  return dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : '';
}

function isLikelyAudioFile(file: File, header: Uint8Array): boolean {
  const ext = getFileExtension(file.name);
  if (AUDIO_FILE_EXTENSIONS.has(ext) || file.type.toLowerCase().startsWith('audio/')) {
    return true;
  }
  if (header.length >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0) {
    return true;
  }
  if (header.length >= 3 && header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) {
    return true;
  }
  if (header.length >= 4) {
    const tag = String.fromCharCode(header[0], header[1], header[2], header[3]);
    if (tag === 'RIFF' || tag === 'fLaC' || tag === 'OggS' || tag === 'FORM') {
      return true;
    }
    if (header[0] === 0x30 && header[1] === 0x26 && header[2] === 0xb2 && header[3] === 0x75) {
      return true;
    }
  }
  if (header.length >= 8) {
    const box = String.fromCharCode(header[4], header[5], header[6], header[7]);
    if (box === 'ftyp') return true;
  }
  return false;
}

function hasBinaryControlBytes(header: Uint8Array): boolean {
  for (let i = 0; i < header.length; i++) {
    const b = header[i];
    if (b === 0x00 || (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d)) {
      return true;
    }
  }
  return false;
}

const SEPARATION_STEPS = [
  '1/12 · Inspecting audio format & exact track length...',
  '2/12 · Scanning full song spectrum & pitch track...',
  '3/12 · Measuring vocalist start & stop timestamps...',
  '4/12 · Clustering solo vs. duet vocal registers...',
  '5/12 · Smoothing brief flickers & bridging breaths...',
  '6/12 · Snapping transitions to quiet energy valleys...',
  '7/12 · Locking smooth pre-planned routing cues...',
  '8/12 · Applying plan-guided vocal & harmonic split...',
  '9/12 · Separating tabla, drums, bass & melodic stems...',
  '10/12 · Mapping instrument durations & cue ranges...',
  '11/12 · Rendering equal-power crossfaded vocal stems...',
  '12/12 · Loading stems & cue map into Studio mixer...',
];

function pickClosestSampleRate(sr: number): SampleRateOption {
  if (SUPPORTED_RATES.includes(sr as SampleRateOption)) {
    return sr as SampleRateOption;
  }
  return sr >= 46000 ? 48000 : 44100;
}

function isDuetActiveFor(
  config: VocalRoutingConfig,
  analysis: VocalRoutingAnalysis | null
): boolean {
  if (config.mode === 'duet') return true;
  if (config.mode === 'solo') return false;
  return analysis?.detectedType === 'duet';
}

function applyDuetPanning(
  duetPair: StemChannel[],
  config: VocalRoutingConfig
): StemChannel[] {
  const width = Math.max(0, Math.min(100, Math.round(config.separationWidth)));
  const v1Pan = config.swapLeftRight ? width : -width;
  const v2Pan = config.swapLeftRight ? -width : width;
  return duetPair.map((s) =>
    s.id === 'vocalist_1'
      ? { ...s, pan: v1Pan }
      : s.id === 'vocalist_2'
      ? { ...s, pan: v2Pan }
      : s
  );
}

function composeRoutedStems(
  baseList: StemChannel[],
  soloVocal: StemChannel | null,
  duetPair: StemChannel[],
  useDuet: boolean,
  config: VocalRoutingConfig
): StemChannel[] {
  const nonLead = baseList.filter(
    (s) => s.id !== 'vocals' && s.id !== 'vocalist_1' && s.id !== 'vocalist_2'
  );
  if (useDuet && duetPair.length === 2) {
    return [...applyDuetPanning(duetPair, config), ...nonLead];
  }
  if (soloVocal) {
    return [{ ...soloVocal, pan: 0 }, ...nonLead];
  }
  return baseList;
}

function mergeDuetStemEdits(fresh: StemChannel[], previous: StemChannel[]): StemChannel[] {
  const byId = new Map(previous.map((s) => [s.id, s]));
  return fresh.map((item) => {
    const prev = byId.get(item.id);
    if (!prev) return item;
    return {
      ...item,
      customName: prev.customName,
      volume: prev.volume,
      gainDb: prev.gainDb,
      stereoWidth: prev.stereoWidth,
      eqLowDb: prev.eqLowDb,
      eqMidDb: prev.eqMidDb,
      eqHighDb: prev.eqHighDb,
      reverb: prev.reverb,
      delayMs: prev.delayMs,
      noiseReduction: prev.noiseReduction,
      enhancement: prev.enhancement,
      mute: prev.mute,
      solo: prev.solo,
      phaseInvert: prev.phaseInvert,
    };
  });
}

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('dashboard');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const [samples, setSamples] = useState<SampleTrackInfo[]>([]);
  const [currentAnalysis, setCurrentAnalysis] = useState<AudioAnalysis | null>(null);
  const [profile, setProfile] = useState<ProcessingProfile>({ ...DEFAULT_PROFILE });
  const [stems, setStems] = useState<StemChannel[]>([]);
  const [isSeparating, setIsSeparating] = useState(false);
  const [separationStepLabel, setSeparationStepLabel] = useState('Separating stems...');
  const [vocalRoutingConfig, setVocalRoutingConfig] = useState<VocalRoutingConfig>({
    ...DEFAULT_VOCAL_ROUTING,
  });
  const [vocalRoutingAnalysis, setVocalRoutingAnalysis] = useState<VocalRoutingAnalysis | null>(
    null
  );
  const [isUpdatingVocalRouting, setIsUpdatingVocalRouting] = useState(false);
  const soloVocalStemRef = useRef<StemChannel | null>(null);
  const duetStemsRef = useRef<StemChannel[]>([]);
  const [monitorMode, setMonitorMode] = useState<ChannelMonitorMode>('both');
  const [masterVolume, setMasterVolume] = useState<number>(1.0);

  const [exportConfig, setExportConfig] = useState<ExportConfig>({
    format: 'wav_24',
    sampleRate: 44100,
    outputFolderLabel: 'Local Downloads / AI Stereo Studio Exports',
    fileNameSuffix: '_StereoMaster',
    exportTarget: 'stereo_mix',
  });
  const [batchQueue, setBatchQueue] = useState<BatchQueueItem[]>([]);
  const [history, setHistory] = useState<HistoryProjectEntry[]>(() => {
    try {
      const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as HistoryProjectEntry[]) : [];
    } catch {
      return [];
    }
  });
  const [customPresets, setCustomPresets] = useState<SavedMixingPreset[]>(() => {
    try {
      const raw = localStorage.getItem(CUSTOM_PRESETS_KEY);
      return raw ? (JSON.parse(raw) as SavedMixingPreset[]) : [];
    } catch {
      return [];
    }
  });

  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [pendingAudioFile, setPendingAudioFile] = useState<File | null>(null);

  const engineRef = useRef<WebAudioStudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new WebAudioStudioEngine();
  }

  const headerFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage failure
    }
  }, [theme]);

  useEffect(() => {
    fetchJson<{ samples?: SampleTrackInfo[] }>('/api/samples')
      .then((data) => {
        if (Array.isArray(data.samples)) {
          setSamples(data.samples);
        }
      })
      .catch(() => {
        setTimeout(() => {
          fetchJson<{ samples?: SampleTrackInfo[] }>('/api/samples')
            .then((data) => {
              if (Array.isArray(data.samples)) setSamples(data.samples);
            })
            .catch(() => {});
        }, 1200);
      });

    return () => {
      engineRef.current?.dispose();
    };
  }, []);

  const logHistory = (entry: HistoryProjectEntry) => {
    setHistory((prev) => {
      const next = [entry, ...prev].slice(0, 25);
      try {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  };

  const clearHistory = () => {
    setHistory([]);
    localStorage.removeItem(HISTORY_STORAGE_KEY);
  };

  const handleChangeStems = (nextStems: StemChannel[]) => {
    const solo = nextStems.find((s) => s.id === 'vocals');
    if (solo) soloVocalStemRef.current = solo;
    const v1 = nextStems.find((s) => s.id === 'vocalist_1');
    const v2 = nextStems.find((s) => s.id === 'vocalist_2');
    if (v1 && v2) duetStemsRef.current = [v1, v2];
    setStems(nextStems);
    engineRef.current?.applyStems(nextStems);
  };

  const handleChangeMonitorMode = (mode: ChannelMonitorMode) => {
    setMonitorMode(mode);
    engineRef.current?.setMonitorMode(mode);
  };

  const handleChangeMasterVolume = (vol: number) => {
    setMasterVolume(vol);
    engineRef.current?.setMasterVolume(vol);
  };

  const handleChangeVocalRouting = async (patch: Partial<VocalRoutingConfig>) => {
    const prevConfig = vocalRoutingConfig;
    const nextConfig: VocalRoutingConfig = {
      mode: patch.mode ?? prevConfig.mode,
      separationWidth:
        patch.separationWidth !== undefined
          ? Math.max(0, Math.min(100, Math.round(patch.separationWidth)))
          : prevConfig.separationWidth,
      swapLeftRight: patch.swapLeftRight ?? prevConfig.swapLeftRight,
      centerBlendOverlaps: patch.centerBlendOverlaps ?? prevConfig.centerBlendOverlaps,
    };
    setVocalRoutingConfig(nextConfig);

    if (stems.length === 0 || !currentAnalysis) return;

    const blendChanged =
      patch.centerBlendOverlaps !== undefined &&
      patch.centerBlendOverlaps !== prevConfig.centerBlendOverlaps;

    if (blendChanged) {
      setIsUpdatingVocalRouting(true);
      try {
        const updated = await fetchJson<{
          vocalRouting: VocalRoutingAnalysis;
          duetStems: StemChannel[];
        }>(`/api/stems/${currentAnalysis.fileId}/vocal-routing`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            centerBlendOverlaps: nextConfig.centerBlendOverlaps,
            forceRegenerate: true,
          }),
        });
        const mergedDuet = applyDuetPanning(
          mergeDuetStemEdits(updated.duetStems, duetStemsRef.current),
          nextConfig
        );
        duetStemsRef.current = mergedDuet;
        setVocalRoutingAnalysis(updated.vocalRouting);
        const useDuet = isDuetActiveFor(nextConfig, updated.vocalRouting);
        if (useDuet) {
          const nextStems = composeRoutedStems(
            stems,
            soloVocalStemRef.current,
            mergedDuet,
            true,
            nextConfig
          );
          setStems(nextStems);
          await engineRef.current!.loadStems(nextStems);
        } else {
          void engineRef.current!.preloadStems(mergedDuet);
        }
      } catch (err) {
        setVocalRoutingConfig(prevConfig);
        setErrorBanner(`Could not update overlap blending: ${(err as Error).message}`);
      } finally {
        setIsUpdatingVocalRouting(false);
      }
      return;
    }

    const prevDuet = isDuetActiveFor(prevConfig, vocalRoutingAnalysis);
    const nextDuet = isDuetActiveFor(nextConfig, vocalRoutingAnalysis);

    if (prevDuet !== nextDuet) {
      const nextStems = composeRoutedStems(
        stems,
        soloVocalStemRef.current,
        duetStemsRef.current,
        nextDuet,
        nextConfig
      );
      setStems(nextStems);
      await engineRef.current!.loadStems(nextStems);
      return;
    }

    if (nextDuet) {
      const updatedDuet = applyDuetPanning(duetStemsRef.current, nextConfig);
      duetStemsRef.current = updatedDuet;
      const byId = new Map(updatedDuet.map((s) => [s.id, s]));
      const nextStems = stems.map((s) => (byId.has(s.id) ? { ...s, pan: byId.get(s.id)!.pan } : s));
      setStems(nextStems);
      engineRef.current?.applyStems(nextStems);
    } else if (patch.mode === 'solo') {
      const nextStems = stems.map((s) => (s.id === 'vocals' ? { ...s, pan: 0 } : s));
      const solo = nextStems.find((s) => s.id === 'vocals');
      if (solo) soloVocalStemRef.current = solo;
      setStems(nextStems);
      engineRef.current?.applyStems(nextStems);
    }
  };

  const handleStemReplaced = async (stemId: StemId) => {
    if (stemId !== 'vocals' || !currentAnalysis) return;
    setIsUpdatingVocalRouting(true);
    try {
      const updated = await fetchJson<{
        vocalRouting: VocalRoutingAnalysis;
        duetStems: StemChannel[];
      }>(`/api/stems/${currentAnalysis.fileId}/vocal-routing`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          centerBlendOverlaps: vocalRoutingConfig.centerBlendOverlaps,
          forceRegenerate: true,
          rescanAudio: true,
        }),
      });
      duetStemsRef.current = applyDuetPanning(updated.duetStems, vocalRoutingConfig);
      setVocalRoutingAnalysis(updated.vocalRouting);
      void engineRef.current?.preloadStems(duetStemsRef.current);
    } catch {
      // keep existing solo stem active
    } finally {
      setIsUpdatingVocalRouting(false);
    }
  };

  const runStemSeparation = async (
    fileId: string,
    modelId?: string,
    routingOverride?: VocalRoutingConfig,
    forceRegenerate = false
  ) => {
    const activeModel = modelId || profile.selectedModelId || 'hybrid_spectral_dsp';
    const activeRouting = routingOverride ?? vocalRoutingConfig;
    setIsSeparating(true);
    let stepIdx = 0;
    setSeparationStepLabel(SEPARATION_STEPS[0]);
    const stepTimer = window.setInterval(() => {
      stepIdx = Math.min(SEPARATION_STEPS.length - 1, stepIdx + 1);
      setSeparationStepLabel(SEPARATION_STEPS[stepIdx]);
    }, 350);

    try {
      const result = await fetchJson<{
        stems: StemChannel[];
        duetStems?: StemChannel[];
        vocalRouting?: VocalRoutingAnalysis;
        modelUsed: string;
      }>(`/api/stems/${fileId}/separate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modelId: activeModel,
          centerBlendOverlaps: activeRouting.centerBlendOverlaps,
          forceRegenerate,
        }),
      });
      setSeparationStepLabel(SEPARATION_STEPS[11]);

      const soloVocal = result.stems.find((s) => s.id === 'vocals') ?? null;
      const duetPair = Array.isArray(result.duetStems) ? result.duetStems : [];
      const vrAnalysis = result.vocalRouting ?? null;

      soloVocalStemRef.current = soloVocal;
      duetStemsRef.current = applyDuetPanning(duetPair, activeRouting);
      setVocalRoutingAnalysis(vrAnalysis);

      const useDuet = isDuetActiveFor(activeRouting, vrAnalysis);
      const routedStems = composeRoutedStems(
        result.stems,
        soloVocal,
        duetStemsRef.current,
        useDuet,
        activeRouting
      );
      setStems(routedStems);
      await engineRef.current!.loadStems(routedStems);

      // Preload inactive vocal buffers so Solo <-> Duet switching is instantaneous
      const inactiveVocals = useDuet
        ? soloVocal
          ? [soloVocal]
          : []
        : duetStemsRef.current;
      if (inactiveVocals.length > 0) {
        void engineRef.current!.preloadStems(inactiveVocals);
      }
    } catch (err) {
      setErrorBanner(`Stem separation warning: ${(err as Error).message}`);
    } finally {
      window.clearInterval(stepTimer);
      setIsSeparating(false);
    }
  };

  const activateAnalyzedTrack = async (analysis: AudioAnalysis) => {
    const isDualMono = analysis.channelClassification === 'Dual-Mono (Identical L/R)';
    await engineRef.current!.loadPreviewUrl(
      analysis.previewUrl,
      analysis.integratedLufs,
      isDualMono
    );
    const freshRouting: VocalRoutingConfig = { ...DEFAULT_VOCAL_ROUTING };
    soloVocalStemRef.current = null;
    duetStemsRef.current = [];
    setVocalRoutingConfig(freshRouting);
    setVocalRoutingAnalysis(null);
    setCurrentAnalysis(analysis);
    setStems([]);
    setProfile({ ...analysis.recommendedProfile });
    setExportConfig((prev) => ({
      ...prev,
      sampleRate: pickClosestSampleRate(analysis.sampleRate),
      exportTarget: 'stereo_mix',
      targetStemId: undefined,
    }));
    setActiveView('studio');

    // Automatically run the 12-step stem separation workflow in background
    void runStemSeparation(
      analysis.fileId,
      analysis.recommendedProfile.selectedModelId,
      freshRouting
    );
  };

  const handleUploadFile = async (file: File) => {
    setPendingAudioFile(null);
    if (getFileExtension(file.name) === '.aiss') {
      await handleImportProject(file);
      return;
    }
    setIsLoadingAudio(true);
    setErrorBanner(null);
    try {
      const analysis = await uploadAudioFileWithChunking(file);
      await activateAnalyzedTrack(analysis);
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setIsLoadingAudio(false);
    }
  };

  const handleLoadSample = async (sampleId: string) => {
    setIsLoadingAudio(true);
    setErrorBanner(null);
    setPendingAudioFile(null);
    try {
      const data = await fetchJson<{ analysis: AudioAnalysis }>(`/api/samples/${sampleId}/load`, {
        method: 'POST',
      });
      await activateAnalyzedTrack(data.analysis);
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setIsLoadingAudio(false);
    }
  };

  const handleSendToBatch = (files: File[]) => {
    const newItems: BatchQueueItem[] = files.map((file) => ({
      id: `batch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      file,
      fileName: file.name,
      fileSize: file.size,
      status: 'queued',
      progress: 0,
      profile: { ...profile },
      useCustomProfile: false,
      exportConfig: { ...exportConfig },
    }));
    setBatchQueue((prev) => [...prev, ...newItems]);
    setActiveView('batch');
  };

  const handleSaveCustomPreset = (name: string) => {
    const preset: SavedMixingPreset = {
      id: `preset_${Date.now()}`,
      name,
      createdAt: new Date().toISOString(),
      profile: { ...profile },
      stemRouting: stems.map((s) => ({
        id: s.id,
        customName: s.customName,
        pan: s.pan,
        volume: s.volume,
        gainDb: s.gainDb,
        stereoWidth: s.stereoWidth,
        mute: s.mute,
        phaseInvert: s.phaseInvert,
      })),
    };
    setCustomPresets((prev) => {
      const next = [preset, ...prev].slice(0, 20);
      try {
        localStorage.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleApplyCustomPreset = (preset: SavedMixingPreset) => {
    setProfile({ ...preset.profile });
    if (stems.length > 0 && preset.stemRouting.length > 0) {
      const routingMap = new Map(preset.stemRouting.map((r) => [r.id, r]));
      const nextStems = stems.map((s) => {
        const r = routingMap.get(s.id);
        return r
          ? {
              ...s,
              customName: r.customName ?? s.customName,
              pan: r.pan,
              volume: r.volume,
              gainDb: r.gainDb,
              stereoWidth: r.stereoWidth,
              mute: r.mute,
              phaseInvert: r.phaseInvert,
            }
          : s;
      });
      handleChangeStems(nextStems);
    }
  };

  const handleDeleteCustomPreset = (id: string) => {
    setCustomPresets((prev) => {
      const next = prev.filter((p) => p.id !== id);
      try {
        localStorage.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleDownloadProject = () => {
    if (!currentAnalysis) return;
    const project: StudioProjectFile = {
      version: '1.0',
      projectName: currentAnalysis.fileName.replace(/\.[^.]+$/, ''),
      savedAt: new Date().toISOString(),
      fileId: currentAnalysis.fileId,
      fileName: currentAnalysis.fileName,
      modelId: profile.selectedModelId,
      profile,
      stems,
      vocalRouting: vocalRoutingConfig,
      exportConfig,
    };
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.projectName || 'AI_Stereo_Studio'}.aiss`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportProject = async (file: File) => {
    setErrorBanner(null);
    setPendingAudioFile(null);
    try {
      const headerBuf = await file.slice(0, 512).arrayBuffer();
      const header = new Uint8Array(headerBuf);
      if (isLikelyAudioFile(file, header)) {
        const canUploadDirectly = AUDIO_FILE_EXTENSIONS.has(getFileExtension(file.name));
        if (canUploadDirectly) {
          setPendingAudioFile(file);
        }
        setErrorBanner(
          `"${file.name}" is an audio file, not a saved .aiss project file. Use "Load Audio" in the top bar${canUploadDirectly ? ' or click "Load as Audio Track"' : ''} to open it as a track.`
        );
        return;
      }
      if (file.size > MAX_PROJECT_FILE_BYTES || hasBinaryControlBytes(header)) {
        throw new Error(
          `"${file.name}" is not a valid AI Stereo Studio (.aiss) project file.`
        );
      }
      const text = (await file.text()).replace(/^\uFEFF/, '').trim();
      let project: StudioProjectFile;
      try {
        project = JSON.parse(text) as StudioProjectFile;
      } catch {
        throw new Error(
          `Could not open "${file.name}": invalid or corrupted .aiss project file.`
        );
      }
      if (!project || !project.profile || !Array.isArray(project.stems)) {
        throw new Error('Invalid .aiss project file format.');
      }
      setProfile({ ...project.profile });
      if (project.exportConfig) setExportConfig({ ...project.exportConfig });
      if (project.vocalRouting) {
        const vr = project.vocalRouting;
        const validMode = vr.mode === 'solo' || vr.mode === 'duet' || vr.mode === 'auto' ? vr.mode : 'auto';
        setVocalRoutingConfig({
          mode: validMode,
          separationWidth:
            typeof vr.separationWidth === 'number' && Number.isFinite(vr.separationWidth)
              ? Math.max(0, Math.min(100, Math.round(vr.separationWidth)))
              : DEFAULT_VOCAL_ROUTING.separationWidth,
          swapLeftRight: Boolean(vr.swapLeftRight),
          centerBlendOverlaps: vr.centerBlendOverlaps !== false,
        });
      }
      if (currentAnalysis && currentAnalysis.fileId === project.fileId) {
        handleChangeStems(project.stems);
        await engineRef.current?.loadStems(project.stems);
      } else if (project.stems.length > 0 && currentAnalysis) {
        // Apply pan/fx routing to current track stems
        const byId = new Map(project.stems.map((s) => [s.id, s]));
        handleChangeStems(
          stems.map((s) => {
            const p = byId.get(s.id);
            return p
              ? {
                  ...s,
                  customName: p.customName,
                  pan: p.pan,
                  volume: p.volume,
                  gainDb: p.gainDb,
                  stereoWidth: p.stereoWidth,
                  eqLowDb: p.eqLowDb,
                  eqMidDb: p.eqMidDb,
                  eqHighDb: p.eqHighDb,
                  reverb: p.reverb,
                  delayMs: p.delayMs,
                  noiseReduction: p.noiseReduction,
                  enhancement: p.enhancement,
                  mute: p.mute,
                  solo: p.solo,
                  phaseInvert: p.phaseInvert,
                }
              : s;
          })
        );
      } else {
        setErrorBanner(
          `Loaded profile settings from "${project.projectName}". Load "${project.fileName}" if you want to restore full audio waveforms.`
        );
      }
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleExportSingleStem = (stemId: StemId) => {
    setExportConfig((prev) => ({
      ...prev,
      exportTarget: 'stem',
      targetStemId: stemId,
    }));
    setActiveView('export');
  };

  return (
    <div className="min-h-screen bg-transparent text-ink flex flex-col">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-line bg-surface/85 backdrop-blur-md">
        <div className="h-[2px] w-full bg-gradient-to-r from-amber-500 via-rose-500 to-sky-500" />
        <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-6">
          <button
            type="button"
            onClick={() => setActiveView('dashboard')}
            className="text-lg font-display font-bold tracking-tight bg-gradient-to-r from-amber-500 via-orange-500 to-rose-500 bg-clip-text text-transparent whitespace-nowrap shrink-0 cursor-pointer"
          >
            AI Stereo Studio
          </button>

          <nav className="flex items-center gap-6 text-sm font-medium overflow-x-auto">
            {(
              [
                ['dashboard', 'Dashboard'],
                ['studio', 'Studio'],
                ['batch', 'Batch Queue'],
                ['export', 'Export'],
              ] as Array<[AppView, string]>
            ).map(([viewKey, label]) => {
              const active = activeView === viewKey;
              return (
                <button
                  key={viewKey}
                  type="button"
                  onClick={() => setActiveView(viewKey)}
                  className={`relative py-5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'text-ink font-semibold'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {label}
                  {active && (
                    <span className="absolute left-0 right-0 bottom-0 h-[2.5px] rounded-t-full bg-gradient-to-r from-amber-500 via-orange-500 to-rose-500" />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line bg-well hover:border-amber-500/60 hover:bg-surface-elev text-ink-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                  <span className="hidden sm:inline">Light</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-indigo-600" />
                  <span className="hidden sm:inline">Dark</span>
                </>
              )}
            </button>
            <input
              ref={headerFileInputRef}
              type="file"
              multiple
              accept=".mp3,.wav,.flac,.aac,.m4a,.ogg,.wma,.aiff,.aif,.opus,audio/*"
              className="hidden"
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                if (files.length === 1) {
                  void handleUploadFile(files[0]);
                } else if (files.length > 1) {
                  handleSendToBatch(files);
                }
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={isLoadingAudio}
              onClick={() => headerFileInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-semibold text-xs shadow-sm transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              {isLoadingAudio ? 'Loading...' : 'Load Audio'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Studio Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6">
        {errorBanner && (
          <div className="mb-5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-4 text-xs text-rose-800 dark:text-rose-200">
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span className="break-words">{errorBanner}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {pendingAudioFile && (
                <button
                  type="button"
                  disabled={isLoadingAudio}
                  onClick={() => {
                    const fileToLoad = pendingAudioFile;
                    void handleUploadFile(fileToLoad);
                  }}
                  className="px-3 py-1 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
                >
                  Load as Audio Track
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setErrorBanner(null);
                  setPendingAudioFile(null);
                }}
                aria-label="Dismiss error"
                className="text-rose-700 hover:text-rose-950 dark:text-rose-300 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {activeView === 'dashboard' && (
          <DashboardView
            samples={samples}
            history={history}
            isLoadingAudio={isLoadingAudio}
            onUploadFile={handleUploadFile}
            onLoadSample={handleLoadSample}
            onSendToBatch={handleSendToBatch}
            onClearHistory={clearHistory}
          />
        )}

        {activeView === 'studio' && (
          <StudioWorkspace
            analysis={currentAnalysis}
            engine={engineRef.current}
            profile={profile}
            stems={stems}
            selectedModelId={profile.selectedModelId || 'hybrid_spectral_dsp'}
            isSeparating={isSeparating}
            separationStepLabel={separationStepLabel}
            vocalRoutingConfig={vocalRoutingConfig}
            vocalRoutingAnalysis={vocalRoutingAnalysis}
            isUpdatingVocalRouting={isUpdatingVocalRouting}
            onChangeVocalRouting={(patch) => {
              void handleChangeVocalRouting(patch);
            }}
            onStemReplaced={(stemId) => {
              void handleStemReplaced(stemId);
            }}
            monitorMode={monitorMode}
            masterVolume={masterVolume}
            customPresets={customPresets}
            onChangeProfile={setProfile}
            onSelectModel={(modelId) => setProfile((prev) => ({ ...prev, selectedModelId: modelId }))}
            onRunSeparation={(modelId) => {
              if (currentAnalysis) {
                void runStemSeparation(currentAnalysis.fileId, modelId, undefined, true);
              }
            }}
            onChangeStems={handleChangeStems}
            onChangeMonitorMode={handleChangeMonitorMode}
            onChangeMasterVolume={handleChangeMasterVolume}
            onExportSingleStem={handleExportSingleStem}
            onSaveCustomPreset={handleSaveCustomPreset}
            onApplyCustomPreset={handleApplyCustomPreset}
            onDeleteCustomPreset={handleDeleteCustomPreset}
            onDownloadProject={handleDownloadProject}
            onImportProject={(file) => {
              void handleImportProject(file);
            }}
            onGoToExport={() => setActiveView('export')}
            onGoToDashboard={() => setActiveView('dashboard')}
          />
        )}

        {activeView === 'batch' && (
          <BatchView
            queue={batchQueue}
            studioProfile={profile}
            defaultExportConfig={exportConfig}
            onUpdateQueue={setBatchQueue}
            onLogHistory={logHistory}
          />
        )}

        {activeView === 'export' && (
          <ExportView
            analysis={currentAnalysis}
            profile={profile}
            stems={stems}
            exportConfig={exportConfig}
            isSeparating={isSeparating}
            vocalRoutingLabel={
              isDuetActiveFor(vocalRoutingConfig, vocalRoutingAnalysis)
                ? `Duet Split (V1 ${vocalRoutingConfig.swapLeftRight ? 'R' : 'L'} · V2 ${vocalRoutingConfig.swapLeftRight ? 'L' : 'R'})`
                : 'Solo Centered (Both Channels)'
            }
            onChangeExportConfig={setExportConfig}
            onLogHistory={logHistory}
            onDownloadProject={handleDownloadProject}
            onGoToDashboard={() => setActiveView('dashboard')}
          />
        )}
      </main>
    </div>
  );
}
