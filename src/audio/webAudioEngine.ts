import type { ProcessingProfile, StemChannel, StemId } from '../types/audio';
import { EQ_FREQUENCIES } from '../types/audio';

export type ChannelMonitorMode = 'both' | 'left_solo' | 'right_solo';

export interface LiveTelemetry {
  leftPeakDb: number;
  rightPeakDb: number;
  leftRmsDb: number;
  rightRmsDb: number;
  correlation: number; // -1 to +1
  stereoWidthEstimate: number; // 0 to 200%
  clipping: boolean;
  stemLevels: Partial<Record<StemId, number>>; // 0 to 1 normalized RMS per stem
  timeL: Float32Array;
  timeR: Float32Array;
  freqMaster: Uint8Array;
  freqDry: Uint8Array;
}

interface StemNodeChain {
  phaseGain: GainNode;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  delay: DelayNode;
  volGain: GainNode;
  panner: StereoPannerNode;
  reverbSend: GainNode;
  analyser: AnalyserNode;
}

function createStereoImpulseResponse(
  ctx: AudioContext,
  durationSec = 1.15,
  decay = 3.0
): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * durationSec);
  const impulse = ctx.createBuffer(2, length, rate);
  const left = impulse.getChannelData(0);
  const right = impulse.getChannelData(1);

  const preDelaySamples = Math.floor(rate * 0.016);
  let lpL = 0;
  let lpR = 0;

  for (let i = preDelaySamples; i < length; i++) {
    const t = (i - preDelaySamples) / (length - preDelaySamples);
    const env = Math.pow(1 - t, decay);
    const rawL = (Math.random() * 2 - 1) * env;
    const rawR = (Math.random() * 2 - 1) * env;
    lpL = lpL * 0.45 + rawL * 0.55;
    lpR = lpR * 0.45 + rawR * 0.55;
    left[i] = lpL * 0.6;
    right[i] = lpR * 0.6;
  }
  return impulse;
}

export class WebAudioStudioEngine {
  private ctx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;

  private stemBuffers = new Map<StemId, AudioBuffer>();
  private stemBufferUrls = new Map<StemId, string>();
  private stemSources = new Map<StemId, AudioBufferSourceNode>();
  private stemChains = new Map<StemId, StemNodeChain>();
  private activeStemsState: StemChannel[] = [];
  private lastProfile: ProcessingProfile | null = null;
  private stemTimeScratch = new Float32Array(256);

  private isPlayingState = false;
  private bypassOriginal = false;
  private monitorMode: ChannelMonitorMode = 'both';
  private masterVolume = 1.0;
  private startTimeCtx = 0;
  private pauseOffset = 0;
  private loopStart = 0;
  private loopEnd = 0;
  private loopEnabled = false;
  private sourceIntegratedLufs = -16;
  private isDualMonoSource = false;

  // DSP nodes (Master & Single-track fallback)
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private stemMixBus: GainNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;
  private humNotch1: BiquadFilterNode | null = null;
  private humNotch2: BiquadFilterNode | null = null;
  private deHissShelf: BiquadFilterNode | null = null;
  private eqNodes: BiquadFilterNode[] = [];
  private bassShelf: BiquadFilterNode | null = null;
  private trebleShelf: BiquadFilterNode | null = null;
  private clarityPeak: BiquadFilterNode | null = null;

  // Stereoizer matrix nodes (used when stems are not yet separated)
  private subMonoLowpass: BiquadFilterNode | null = null;
  private subMonoGain: GainNode | null = null;
  private spatialHighpass: BiquadFilterNode | null = null;
  private allPassL1: BiquadFilterNode | null = null;
  private allPassL2: BiquadFilterNode | null = null;
  private allPassR1: BiquadFilterNode | null = null;
  private allPassR2: BiquadFilterNode | null = null;
  private delayL: DelayNode | null = null;
  private delayR: DelayNode | null = null;
  private midCenterGain: GainNode | null = null;
  private sideDecorGainL: GainNode | null = null;
  private sideDecorGainR: GainNode | null = null;
  private leftBusGain: GainNode | null = null;
  private rightBusGain: GainNode | null = null;

  // Reverb / Ambience
  private reverbSend: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private reverbReturn: GainNode | null = null;

  // Dynamics & Limiting & Monitor Channel Solo
  private compressor: DynamicsCompressorNode | null = null;
  private makeupGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private monitorLeftGain: GainNode | null = null;
  private monitorRightGain: GainNode | null = null;
  private masterOutputGain: GainNode | null = null;

  // Metering & Analyzers
  private analyserMaster: AnalyserNode | null = null;
  private analyserDry: AnalyserNode | null = null;
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;

  private timeL = new Float32Array(512);
  private timeR = new Float32Array(512);
  private freqMaster = new Uint8Array(1024);
  private freqDry = new Uint8Array(1024);

  private onEndedCallback?: () => void;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    return this.ctx;
  }

  private async fetchWithRetry(url: string, init?: RequestInit): Promise<Response> {
    const maxAttempts = 4;
    let res: Response | null = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      res = await fetch(url, init);
      if ((res.status === 429 || res.status === 503) && attempt < maxAttempts - 1) {
        const retryHdr = res.headers.get('retry-after');
        const hdrSec = retryHdr ? Number.parseFloat(retryHdr) : NaN;
        const waitMs =
          Number.isFinite(hdrSec) && hdrSec > 0
            ? Math.min(8000, Math.round(hdrSec * 1000))
            : 900 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      break;
    }
    if (!res) throw new Error('Network error while fetching audio');
    return res;
  }

  private async fetchAudioArrayBuffer(url: string): Promise<ArrayBuffer> {
    const res = await this.fetchWithRetry(url);
    if (res.ok) {
      return res.arrayBuffer();
    }
    if (res.status >= 500 || res.status === 413) {
      const chunks: Uint8Array[] = [];
      let offset = 0;
      let totalSize = Infinity;
      const chunkLen = 12 * 1024 * 1024;
      while (offset < totalSize) {
        const partRes = await this.fetchWithRetry(url, {
          headers: { Range: `bytes=${offset}-${offset + chunkLen - 1}` },
        });
        if (!partRes.ok && partRes.status !== 206) {
          throw new Error(`Failed to fetch audio preview (${partRes.status})`);
        }
        const rangeHdr = partRes.headers.get('Content-Range');
        if (rangeHdr) {
          const m = rangeHdr.match(/\/(\d+)$/);
          if (m) totalSize = Number.parseInt(m[1], 10);
        } else {
          totalSize = 0;
        }
        const buf = new Uint8Array(await partRes.arrayBuffer());
        if (buf.byteLength === 0) break;
        chunks.push(buf);
        offset += buf.byteLength;
        if (partRes.status === 200) break;
      }
      const combined = new Uint8Array(chunks.reduce((acc, c) => acc + c.byteLength, 0));
      let pos = 0;
      for (const c of chunks) {
        combined.set(c, pos);
        pos += c.byteLength;
      }
      return combined.buffer;
    }
    throw new Error(`Failed to fetch audio preview (${res.status})`);
  }

  public async loadPreviewUrl(
    url: string,
    integratedLufs: number,
    isDualMono: boolean,
    onEnded?: () => void
  ): Promise<AudioBuffer> {
    this.stop();
    this.clearStems();
    const ctx = this.ensureContext();
    this.sourceIntegratedLufs = integratedLufs;
    this.isDualMonoSource = isDualMono;
    this.onEndedCallback = onEnded;

    const arrayBuffer = await this.fetchAudioArrayBuffer(url);
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    this.buffer = decoded;
    this.pauseOffset = 0;
    this.loopStart = 0;
    this.loopEnd = decoded.duration;
    return decoded;
  }

  public clearStems(): void {
    this.stopSourcesOnly();
    this.stemBuffers.clear();
    this.stemBufferUrls.clear();
    this.stemChains.forEach((chain) => {
      try {
        chain.panner.disconnect();
        chain.reverbSend.disconnect();
      } catch {
        // ignore
      }
    });
    this.stemChains.clear();
    this.activeStemsState = [];
  }

  private async runWithConcurrency<T>(
    items: T[],
    limit: number,
    workerFn: (item: T) => Promise<void>
  ): Promise<void> {
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        await workerFn(items[idx]);
      }
    });
    await Promise.all(runners);
  }

  public async preloadStems(stems: StemChannel[]): Promise<void> {
    const ctx = this.ensureContext();
    this.buildGraphIfNeeded(ctx);
    await this.runWithConcurrency(stems, 3, async (stem) => {
      if (this.stemBufferUrls.get(stem.id) === stem.audioUrl && this.stemBuffers.has(stem.id)) {
        return;
      }
      try {
        const buf = await this.fetchAudioArrayBuffer(stem.audioUrl);
        const decoded = await ctx.decodeAudioData(buf);
        this.stemBuffers.set(stem.id, decoded);
        this.stemBufferUrls.set(stem.id, stem.audioUrl);
        this.ensureStemChain(ctx, stem);
      } catch (err) {
        console.warn(`Could not preload stem ${stem.id}:`, err);
      }
    });
  }

  public async loadStems(stems: StemChannel[]): Promise<void> {
    const ctx = this.ensureContext();
    this.buildGraphIfNeeded(ctx);

    const prevKey = this.activeStemsState.map((s) => `${s.id}:${s.audioUrl}`).join('|');
    const nextKey = stems.map((s) => `${s.id}:${s.audioUrl}`).join('|');
    this.activeStemsState = stems;

    await this.runWithConcurrency(stems, 3, async (stem) => {
      if (this.stemBufferUrls.get(stem.id) === stem.audioUrl && this.stemBuffers.has(stem.id)) {
        this.ensureStemChain(ctx, stem);
        return;
      }
      try {
        const buf = await this.fetchAudioArrayBuffer(stem.audioUrl);
        const decoded = await ctx.decodeAudioData(buf);
        this.stemBuffers.set(stem.id, decoded);
        this.stemBufferUrls.set(stem.id, stem.audioUrl);
        this.ensureStemChain(ctx, stem);
      } catch (err) {
        console.warn(`Could not decode stem ${stem.id}:`, err);
      }
    });
    this.applyStems(stems);

    if (this.isPlayingState && this.lastProfile && prevKey !== nextKey) {
      await this.play(this.lastProfile, this.getCurrentTime());
    }
  }

  public async reloadSingleStem(stem: StemChannel): Promise<void> {
    const ctx = this.ensureContext();
    this.buildGraphIfNeeded(ctx);
    const buf = await this.fetchAudioArrayBuffer(stem.audioUrl);
    const decoded = await ctx.decodeAudioData(buf);
    this.stemBuffers.set(stem.id, decoded);
    this.stemBufferUrls.set(stem.id, stem.audioUrl);
    this.ensureStemChain(ctx, stem);
    if (this.isPlayingState && this.lastProfile) {
      await this.play(this.lastProfile, this.getCurrentTime());
    }
  }

  private ensureStemChain(ctx: AudioContext, stem: StemChannel): StemNodeChain {
    const existing = this.stemChains.get(stem.id);
    if (existing) return existing;

    const phaseGain = ctx.createGain();
    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.value = 120;

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.frequency.value = 1200;
    eqMid.Q.value = 1.0;

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'highshelf';
    eqHigh.frequency.value = 6000;

    const delay = ctx.createDelay(0.25);
    const volGain = ctx.createGain();
    const panner = ctx.createStereoPanner();
    const reverbSend = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;

    phaseGain.connect(eqLow);
    eqLow.connect(eqMid);
    eqMid.connect(eqHigh);
    eqHigh.connect(delay);
    delay.connect(volGain);
    volGain.connect(analyser);
    volGain.connect(panner);
    panner.connect(reverbSend);

    panner.connect(this.stemMixBus!);
    reverbSend.connect(this.convolver!);

    const chain: StemNodeChain = {
      phaseGain,
      eqLow,
      eqMid,
      eqHigh,
      delay,
      volGain,
      panner,
      reverbSend,
      analyser,
    };
    this.stemChains.set(stem.id, chain);
    return chain;
  }

  public applyStems(stems: StemChannel[]): void {
    this.activeStemsState = stems;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const activeIds = new Set(stems.map((s) => s.id));
    const anySolo = stems.some((s) => s.solo);
    // Partition-of-unity stems sum cleanly without overlap; match server mixStemsAndExport compScale
    const normComp = 0.88;

    // Silence any cached stem chains that are not in the active routing set (e.g. vocals vs vocalist_1/2)
    this.stemChains.forEach((chain, stemId) => {
      if (!activeIds.has(stemId)) {
        chain.volGain.gain.setTargetAtTime(0, now, 0.015);
        chain.reverbSend.gain.setTargetAtTime(0, now, 0.015);
      }
    });

    for (const stem of stems) {
      const chain = this.stemChains.get(stem.id);
      if (!chain) continue;

      const isActive = anySolo ? stem.solo : !stem.mute;
      const gainLinear = isActive
        ? (stem.volume / 100) * Math.pow(10, stem.gainDb / 20) * normComp
        : 0;

      chain.phaseGain.gain.setTargetAtTime(stem.phaseInvert ? -1 : 1, now, 0.015);
      chain.eqLow.gain.setTargetAtTime(stem.eqLowDb, now, 0.02);
      chain.eqMid.gain.setTargetAtTime(stem.eqMidDb, now, 0.02);
      chain.eqHigh.gain.setTargetAtTime(stem.eqHighDb + (stem.enhancement / 100) * 2.0, now, 0.02);
      chain.delay.delayTime.setTargetAtTime(Math.max(0, stem.delayMs / 1000), now, 0.02);
      chain.volGain.gain.setTargetAtTime(gainLinear, now, 0.02);
      chain.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, stem.pan / 100)), now, 0.02);
      chain.reverbSend.gain.setTargetAtTime(
        isActive ? (stem.reverb / 100) * 0.16 : 0,
        now,
        0.02
      );
    }
  }

  public hasSeparatedStems(): boolean {
    return this.stemBuffers.size > 0;
  }

  public getDuration(): number {
    return this.buffer?.duration ?? 0;
  }

  public getIsPlaying(): boolean {
    return this.isPlayingState;
  }

  public getCurrentTime(): number {
    if (!this.buffer) return 0;
    if (!this.isPlayingState || !this.ctx) {
      return this.pauseOffset;
    }
    const elapsed = this.ctx.currentTime - this.startTimeCtx;
    if (this.loopEnabled && this.loopEnd > this.loopStart) {
      const loopLen = this.loopEnd - this.loopStart;
      if (elapsed >= 0) {
        return this.loopStart + ((this.pauseOffset - this.loopStart + elapsed) % loopLen);
      }
    }
    const pos = this.pauseOffset + elapsed;
    return Math.min(this.buffer.duration, Math.max(0, pos));
  }

  public setLoopRegion(enabled: boolean, startSec: number, endSec: number): void {
    this.loopEnabled = enabled;
    this.loopStart = Math.max(0, startSec);
    this.loopEnd = Math.max(this.loopStart + 0.1, endSec);
    const clampedEnd = Math.min(this.getDuration(), this.loopEnd);

    if (this.source && this.buffer) {
      this.source.loop = this.loopEnabled;
      this.source.loopStart = this.loopStart;
      this.source.loopEnd = clampedEnd;
    }
    this.stemSources.forEach((src) => {
      src.loop = this.loopEnabled;
      src.loopStart = this.loopStart;
      src.loopEnd = clampedEnd;
    });
  }

  public setBypassOriginal(bypass: boolean): void {
    this.bypassOriginal = bypass;
    if (!this.ctx || !this.dryGain || !this.wetGain) return;
    const now = this.ctx.currentTime;
    this.dryGain.gain.setTargetAtTime(bypass ? 1.0 : 0.0, now, 0.015);
    this.wetGain.gain.setTargetAtTime(bypass ? 0.0 : 1.0, now, 0.015);
  }

  public setMonitorMode(mode: ChannelMonitorMode): void {
    this.monitorMode = mode;
    if (!this.ctx || !this.monitorLeftGain || !this.monitorRightGain) return;
    const now = this.ctx.currentTime;
    this.monitorLeftGain.gain.setTargetAtTime(mode === 'right_solo' ? 0.0 : 1.0, now, 0.015);
    this.monitorRightGain.gain.setTargetAtTime(mode === 'left_solo' ? 0.0 : 1.0, now, 0.015);
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1.5, vol));
    if (!this.ctx || !this.masterOutputGain) return;
    this.masterOutputGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.015);
  }

  public async play(profile: ProcessingProfile, fromSec?: number): Promise<void> {
    if (!this.buffer) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    this.stopSourcesOnly();
    this.buildGraphIfNeeded(ctx);
    this.applyProfile(profile);
    if (this.activeStemsState.length > 0) {
      this.applyStems(this.activeStemsState);
    }

    const startOffset =
      typeof fromSec === 'number'
        ? Math.max(0, Math.min(this.buffer.duration - 0.02, fromSec))
        : this.pauseOffset >= this.buffer.duration - 0.05
        ? 0
        : this.pauseOffset;

    const effectiveStart =
      this.loopEnabled && this.loopEnd > this.loopStart
        ? startOffset >= this.loopStart && startOffset < this.loopEnd
          ? startOffset
          : this.loopStart
        : startOffset;

    this.pauseOffset = effectiveStart;

    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.loop = this.loopEnabled;
    if (this.loopEnabled && this.loopEnd > this.loopStart) {
      src.loopStart = this.loopStart;
      src.loopEnd = Math.min(this.buffer.duration, this.loopEnd);
    }

    // Dry original path always available for A/B switch
    src.connect(this.dryGain!);
    src.connect(this.analyserDry!);

    const activeReadyStems = this.activeStemsState.filter((s) => this.stemBuffers.has(s.id));
    if (activeReadyStems.length > 0) {
      // Multi-stem playback mode (only play currently routed stems to avoid doubling vocals)
      for (const stem of activeReadyStems) {
        const sBuf = this.stemBuffers.get(stem.id);
        const chain = this.stemChains.get(stem.id);
        if (!sBuf || !chain) continue;
        const sSrc = ctx.createBufferSource();
        sSrc.buffer = sBuf;
        sSrc.loop = this.loopEnabled;
        if (this.loopEnabled && this.loopEnd > this.loopStart) {
          sSrc.loopStart = this.loopStart;
          sSrc.loopEnd = Math.min(sBuf.duration, this.loopEnd);
        }
        sSrc.connect(chain.phaseGain);
        this.stemSources.set(stem.id, sSrc);
      }
    } else {
      // Single-track stereoizer fallback before stem separation
      src.connect(this.rumbleFilter!);
    }

    src.onended = () => {
      if (this.source === src && !src.loop) {
        this.isPlayingState = false;
        this.pauseOffset = 0;
        this.stopSourcesOnly();
        this.onEndedCallback?.();
      }
    };

    this.source = src;
    this.startTimeCtx = ctx.currentTime;
    this.isPlayingState = true;

    const syncWhen = ctx.currentTime + 0.015;
    src.start(syncWhen, effectiveStart);
    this.stemSources.forEach((sSrc) => {
      sSrc.start(syncWhen, effectiveStart);
    });
  }

  public pause(): void {
    if (!this.isPlayingState) return;
    this.pauseOffset = this.getCurrentTime();
    this.stopSourcesOnly();
    this.isPlayingState = false;
  }

  public stop(): void {
    this.stopSourcesOnly();
    this.isPlayingState = false;
    this.pauseOffset = 0;
  }

  public seek(sec: number, profile: ProcessingProfile): void {
    const clamped = Math.max(0, Math.min(this.getDuration(), sec));
    this.pauseOffset = clamped;
    if (this.isPlayingState) {
      void this.play(profile, clamped);
    }
  }

  private stopSourcesOnly(): void {
    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
        this.source.disconnect();
      } catch {
        // ignore
      }
      this.source = null;
    }
    this.stemSources.forEach((sSrc) => {
      try {
        sSrc.stop();
        sSrc.disconnect();
      } catch {
        // ignore
      }
    });
    this.stemSources.clear();
  }

  private buildGraphIfNeeded(ctx: AudioContext): void {
    if (this.dryGain) return;

    this.dryGain = ctx.createGain();
    this.wetGain = ctx.createGain();
    this.dryGain.gain.value = this.bypassOriginal ? 1 : 0;
    this.wetGain.gain.value = this.bypassOriginal ? 0 : 1;

    this.stemMixBus = ctx.createGain();
    this.stemMixBus.gain.value = 1.0;

    // Restoration filters
    this.rumbleFilter = ctx.createBiquadFilter();
    this.rumbleFilter.type = 'highpass';
    this.rumbleFilter.frequency.value = 65;

    this.humNotch1 = ctx.createBiquadFilter();
    this.humNotch1.type = 'notch';
    this.humNotch1.frequency.value = 50;
    this.humNotch1.Q.value = 14;

    this.humNotch2 = ctx.createBiquadFilter();
    this.humNotch2.type = 'notch';
    this.humNotch2.frequency.value = 100;
    this.humNotch2.Q.value = 14;

    this.deHissShelf = ctx.createBiquadFilter();
    this.deHissShelf.type = 'highshelf';
    this.deHissShelf.frequency.value = 11500;
    this.deHissShelf.gain.value = 0;

    // 10-band parametric EQ
    this.eqNodes = EQ_FREQUENCIES.map((freq) => {
      const node = ctx.createBiquadFilter();
      node.type = 'peaking';
      node.frequency.value = freq;
      node.Q.value = 1.41;
      node.gain.value = 0;
      return node;
    });

    this.bassShelf = ctx.createBiquadFilter();
    this.bassShelf.type = 'lowshelf';
    this.bassShelf.frequency.value = 105;
    this.bassShelf.gain.value = 0;

    this.trebleShelf = ctx.createBiquadFilter();
    this.trebleShelf.type = 'highshelf';
    this.trebleShelf.frequency.value = 7500;
    this.trebleShelf.gain.value = 0;

    this.clarityPeak = ctx.createBiquadFilter();
    this.clarityPeak.type = 'peaking';
    this.clarityPeak.frequency.value = 3400;
    this.clarityPeak.Q.value = 1.2;
    this.clarityPeak.gain.value = 0;

    // Single-track chain
    this.rumbleFilter.connect(this.humNotch1);
    this.humNotch1.connect(this.humNotch2);
    this.humNotch2.connect(this.deHissShelf);

    let prev: AudioNode = this.deHissShelf;
    for (const eq of this.eqNodes) {
      prev.connect(eq);
      prev = eq;
    }
    prev.connect(this.bassShelf);
    this.bassShelf.connect(this.trebleShelf);
    this.trebleShelf.connect(this.clarityPeak);

    // Mono-to-Stereo fallback matrix
    this.subMonoLowpass = ctx.createBiquadFilter();
    this.subMonoLowpass.type = 'lowpass';
    this.subMonoLowpass.frequency.value = 130;
    this.subMonoGain = ctx.createGain();
    this.subMonoGain.gain.value = 1.0;

    this.spatialHighpass = ctx.createBiquadFilter();
    this.spatialHighpass.type = 'highpass';
    this.spatialHighpass.frequency.value = 130;

    this.midCenterGain = ctx.createGain();
    this.midCenterGain.gain.value = 0.85;

    this.allPassL1 = ctx.createBiquadFilter();
    this.allPassL1.type = 'allpass';
    this.allPassL1.frequency.value = 420;
    this.allPassL1.Q.value = 1.1;

    this.allPassL2 = ctx.createBiquadFilter();
    this.allPassL2.type = 'allpass';
    this.allPassL2.frequency.value = 1950;
    this.allPassL2.Q.value = 1.1;

    this.allPassR1 = ctx.createBiquadFilter();
    this.allPassR1.type = 'allpass';
    this.allPassR1.frequency.value = 690;
    this.allPassR1.Q.value = 1.1;

    this.allPassR2 = ctx.createBiquadFilter();
    this.allPassR2.type = 'allpass';
    this.allPassR2.frequency.value = 3150;
    this.allPassR2.Q.value = 1.1;

    this.delayL = ctx.createDelay(0.05);
    this.delayL.delayTime.value = 0.002;
    this.delayR = ctx.createDelay(0.05);
    this.delayR.delayTime.value = 0.0045;

    this.sideDecorGainL = ctx.createGain();
    this.sideDecorGainL.gain.value = 0.35;
    this.sideDecorGainR = ctx.createGain();
    this.sideDecorGainR.gain.value = -0.35;

    this.leftBusGain = ctx.createGain();
    this.rightBusGain = ctx.createGain();

    const stereoMerger = ctx.createChannelMerger(2);

    this.clarityPeak.connect(this.subMonoLowpass);
    this.subMonoLowpass.connect(this.subMonoGain);
    this.subMonoGain.connect(this.leftBusGain);
    this.subMonoGain.connect(this.rightBusGain);

    this.clarityPeak.connect(this.spatialHighpass);
    this.spatialHighpass.connect(this.midCenterGain);
    this.midCenterGain.connect(this.leftBusGain);
    this.midCenterGain.connect(this.rightBusGain);

    this.spatialHighpass.connect(this.allPassL1);
    this.allPassL1.connect(this.allPassL2);
    this.allPassL2.connect(this.delayL);
    this.delayL.connect(this.sideDecorGainL);
    this.sideDecorGainL.connect(this.leftBusGain);

    this.spatialHighpass.connect(this.allPassR1);
    this.allPassR1.connect(this.allPassR2);
    this.allPassR2.connect(this.delayR);
    this.delayR.connect(this.sideDecorGainR);
    this.sideDecorGainR.connect(this.rightBusGain);

    // Stereo Ambience / Convolver Reverb (shared by fallback and stem sends)
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.15;
    this.convolver = ctx.createConvolver();
    this.convolver.channelCountMode = 'explicit';
    this.convolver.channelCount = 2;
    this.convolver.buffer = createStereoImpulseResponse(ctx, 1.15, 3.0);
    this.reverbReturn = ctx.createGain();
    this.reverbReturn.gain.value = 0.42;

    this.spatialHighpass.connect(this.reverbSend);
    this.reverbSend.connect(this.convolver);
    this.convolver.connect(this.reverbReturn);

    this.leftBusGain.connect(stereoMerger, 0, 0);
    this.rightBusGain.connect(stereoMerger, 0, 1);

    // Dynamics & Limiting
    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -16;
    this.compressor.ratio.value = 2.5;
    this.compressor.attack.value = 0.012;
    this.compressor.release.value = 0.14;

    this.makeupGain = ctx.createGain();
    this.makeupGain.gain.value = 1.0;

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.2;
    this.limiter.knee.value = 1.0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.05;

    // Both single-track stereoMerger and stemMixBus feed master dynamics
    stereoMerger.connect(this.compressor);
    this.stemMixBus.connect(this.compressor);
    this.reverbReturn.connect(this.compressor);

    this.compressor.connect(this.makeupGain);
    this.makeupGain.connect(this.limiter);
    this.limiter.connect(this.wetGain);

    // Master Bus + L/R Monitor Channel Solo + Analyzers
    const preMonitorBus = ctx.createGain();
    this.dryGain.connect(preMonitorBus);
    this.wetGain.connect(preMonitorBus);

    const monitorSplitter = ctx.createChannelSplitter(2);
    const monitorMerger = ctx.createChannelMerger(2);
    this.monitorLeftGain = ctx.createGain();
    this.monitorRightGain = ctx.createGain();
    this.monitorLeftGain.gain.value = this.monitorMode === 'right_solo' ? 0 : 1;
    this.monitorRightGain.gain.value = this.monitorMode === 'left_solo' ? 0 : 1;

    preMonitorBus.connect(monitorSplitter);
    monitorSplitter.connect(this.monitorLeftGain, 0);
    monitorSplitter.connect(this.monitorRightGain, 1);
    this.monitorLeftGain.connect(monitorMerger, 0, 0);
    this.monitorRightGain.connect(monitorMerger, 0, 1);

    this.masterOutputGain = ctx.createGain();
    this.masterOutputGain.gain.value = this.masterVolume;
    monitorMerger.connect(this.masterOutputGain);

    this.analyserMaster = ctx.createAnalyser();
    this.analyserMaster.fftSize = 2048;
    this.analyserMaster.smoothingTimeConstant = 0.8;

    this.analyserDry = ctx.createAnalyser();
    this.analyserDry.fftSize = 2048;
    this.analyserDry.smoothingTimeConstant = 0.8;

    const meterSplitter = ctx.createChannelSplitter(2);
    this.analyserL = ctx.createAnalyser();
    this.analyserL.fftSize = 512;
    this.analyserR = ctx.createAnalyser();
    this.analyserR.fftSize = 512;

    this.masterOutputGain.connect(this.analyserMaster);
    this.masterOutputGain.connect(meterSplitter);
    meterSplitter.connect(this.analyserL, 0);
    meterSplitter.connect(this.analyserR, 1);
    this.masterOutputGain.connect(ctx.destination);
  }

  public applyProfile(profile: ProcessingProfile): void {
    this.lastProfile = profile;
    if (!this.ctx || !this.rumbleFilter) return;
    const now = this.ctx.currentTime;

    this.rumbleFilter.frequency.setTargetAtTime(profile.lowFreqCleanup ? 65 : 18, now, 0.02);

    const humHz = profile.humFrequency === 60 ? 60 : 50;
    this.humNotch1!.frequency.setTargetAtTime(humHz, now, 0.02);
    this.humNotch2!.frequency.setTargetAtTime(humHz * 2, now, 0.02);
    this.humNotch1!.Q.setTargetAtTime(profile.hissHumRemoval ? 14 : 0.1, now, 0.02);
    this.humNotch2!.Q.setTargetAtTime(profile.hissHumRemoval ? 14 : 0.1, now, 0.02);

    const deHissDb =
      (profile.hissHumRemoval ? -2.2 : 0) - (profile.noiseReduction / 100) * 3.0;
    this.deHissShelf!.gain.setTargetAtTime(deHissDb, now, 0.02);

    profile.eqBands.forEach((gain, idx) => {
      if (this.eqNodes[idx]) {
        this.eqNodes[idx].gain.setTargetAtTime(gain, now, 0.02);
      }
    });
    this.bassShelf!.gain.setTargetAtTime(profile.bassEnhancement, now, 0.02);
    this.trebleShelf!.gain.setTargetAtTime(profile.trebleEnhancement, now, 0.02);
    this.clarityPeak!.gain.setTargetAtTime((profile.highFreqClarity / 100) * 3.8, now, 0.02);

    const widthNorm = Math.max(0, Math.min(2.0, profile.stereoWidth / 100));
    const vocalNorm = Math.max(0, Math.min(1.0, profile.vocalCenter / 100));
    const modeScale =
      profile.mode === 'natural'
        ? 0.45
        : profile.mode === 'ai_intelligent'
        ? 0.72
        : profile.mode === 'studio_wide'
        ? 1.05
        : profile.mode === 'cinematic'
        ? 0.85
        : 0.78;

    const sideAmount = widthNorm * modeScale * (1.2 - vocalNorm * 0.42);
    const midAmount = 0.78 + vocalNorm * 0.25;

    const baseDelayMs =
      profile.mode === 'natural'
        ? 0.0018
        : profile.mode === 'studio_wide'
        ? 0.0065
        : profile.mode === 'cinematic'
        ? 0.0045
        : 0.0032;

    this.delayL!.delayTime.setTargetAtTime(baseDelayMs, now, 0.02);
    this.delayR!.delayTime.setTargetAtTime(baseDelayMs * (1.4 + widthNorm * 0.3), now, 0.02);

    this.midCenterGain!.gain.setTargetAtTime(midAmount, now, 0.02);
    this.sideDecorGainL!.gain.setTargetAtTime(sideAmount, now, 0.02);
    this.sideDecorGainR!.gain.setTargetAtTime(-sideAmount, now, 0.02);

    const bal = Math.max(-1, Math.min(1, profile.balance / 50));
    const lGain = bal > 0 ? 1 - bal * 0.65 : 1;
    const rGain = bal < 0 ? 1 + bal * 0.65 : 1;
    this.leftBusGain!.gain.setTargetAtTime(lGain, now, 0.02);
    this.rightBusGain!.gain.setTargetAtTime(rGain, now, 0.02);

    const ambienceMix = (profile.reverb * 0.7 + profile.stereoAmbience * 0.3) / 100;
    this.reverbSend!.gain.setTargetAtTime(ambienceMix * 0.48, now, 0.03);
    this.reverbReturn!.gain.setTargetAtTime(0.42, now, 0.03);

    const compRatio = 1 + (profile.compressionIntensity / 100) * 4.0;
    const compThresh = -10 - (profile.compressionIntensity / 100) * 16;
    this.compressor!.ratio.setTargetAtTime(compRatio, now, 0.02);
    this.compressor!.threshold.setTargetAtTime(compThresh, now, 0.02);

    let gainDb = 0;
    if (profile.loudnessNormEnabled) {
      const delta = profile.outputLoudness - this.sourceIntegratedLufs;
      gainDb = Math.max(-6, Math.min(9, delta));
    }
    const linearMakeup = Math.pow(10, gainDb / 20) * (this.isDualMonoSource ? 0.95 : 1.0);
    this.makeupGain!.gain.setTargetAtTime(linearMakeup, now, 0.03);

    this.limiter!.threshold.setTargetAtTime(profile.distortionGuard ? -1.0 : -0.1, now, 0.02);
  }

  public getTelemetry(): LiveTelemetry | null {
    if (!this.analyserL || !this.analyserR || !this.analyserMaster || !this.analyserDry) {
      return null;
    }

    this.analyserL.getFloatTimeDomainData(this.timeL);
    this.analyserR.getFloatTimeDomainData(this.timeR);
    this.analyserMaster.getByteFrequencyData(this.freqMaster);
    this.analyserDry.getByteFrequencyData(this.freqDry);

    let peakL = 0;
    let peakR = 0;
    let sumSqL = 0;
    let sumSqR = 0;
    let sumLR = 0;
    let midSq = 0;
    let sideSq = 0;

    const len = this.timeL.length;
    for (let i = 0; i < len; i++) {
      const l = this.timeL[i];
      const r = this.timeR[i];
      const absL = Math.abs(l);
      const absR = Math.abs(r);
      if (absL > peakL) peakL = absL;
      if (absR > peakR) peakR = absR;
      sumSqL += l * l;
      sumSqR += r * r;
      sumLR += l * r;
      const m = (l + r) * 0.5;
      const s = (l - r) * 0.5;
      midSq += m * m;
      sideSq += s * s;
    }

    const activeIds = new Set(this.activeStemsState.map((s) => s.id));
    const stemLevels: Partial<Record<StemId, number>> = {};
    this.stemChains.forEach((chain, stemId) => {
      if (!activeIds.has(stemId)) return;
      chain.analyser.getFloatTimeDomainData(this.stemTimeScratch);
      let sSq = 0;
      for (let i = 0; i < this.stemTimeScratch.length; i++) {
        const v = this.stemTimeScratch[i];
        sSq += v * v;
      }
      const rms = Math.sqrt(sSq / this.stemTimeScratch.length);
      stemLevels[stemId] = Math.min(1, rms * 3.5);
    });

    const toDb = (val: number) => (val <= 1e-6 ? -72 : Math.max(-72, 20 * Math.log10(val)));
    const rmsL = Math.sqrt(sumSqL / len);
    const rmsR = Math.sqrt(sumSqR / len);
    const denom = Math.sqrt(sumSqL * sumSqR);
    const correlation = denom > 1e-9 ? Math.max(-1, Math.min(1, sumLR / denom)) : 1.0;

    const widthRatio = midSq > 1e-9 ? Math.sqrt(sideSq / midSq) : 0;
    const stereoWidthEstimate = Math.min(200, Math.round(widthRatio * 140));

    return {
      leftPeakDb: toDb(peakL),
      rightPeakDb: toDb(peakR),
      leftRmsDb: toDb(rmsL),
      rightRmsDb: toDb(rmsR),
      correlation,
      stereoWidthEstimate,
      clipping: peakL >= 0.99 || peakR >= 0.99,
      stemLevels,
      timeL: this.timeL,
      timeR: this.timeR,
      freqMaster: this.freqMaster,
      freqDry: this.freqDry,
    };
  }

  public dispose(): void {
    this.stop();
    this.clearStems();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
