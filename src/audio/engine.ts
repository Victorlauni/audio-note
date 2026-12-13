import SignalsmithStretch, { type StretchNode } from 'signalsmith-stretch';
import type { LoopRegion } from '../types/project';
import {
  createDefaultStemMixerState,
  getEffectiveGuitarSubGains,
  getEffectiveStemGains,
  isUnityStemMix,
  type ComputedGuitarSplit,
  type StemMixerState,
  type StoredProjectStems,
} from '../types/stems';
import { clamp } from '../utils/time';
import { WebAudioDspChain } from './dspChain';
import { createDefaultEqSettings, type EqSettings } from './eqPresets';
import { mixStemsIntoBaseBuffer } from './stemMixer';
import { DEFAULT_BAR_COUNT, downsampleChannelData } from './waveform';

/** Track identifier reserved for future multi-stem AI separation (e.g. vocals, guitar, bass, drums). */
export type StemTrackId = 'mix';

export type StretchMode = 'wasm' | 'native';

export interface MediaLoadInfo {
  duration: number;
  hasVideo: boolean;
  stretchMode: StretchMode;
  decodedPeaks?: number[];
  sampleRate?: number;
  channels?: number;
}

export interface AudioEngineCallbacks {
  onTimeUpdate?: (time: number) => void;
  onPlayStateChange?: (isPlaying: boolean) => void;
  onEnded?: () => void;
  onError?: (message: string) => void;
}

/**
 * Extensible playback engine contract.
 * Primary mode runs Signalsmith Stretch (WASM + AudioWorklet) through WebAudioDspChain,
 * with automatic fallback to HTMLMediaElement when a container codec isn't Web Audio decodable.
 */
export interface AudioEngineInterface {
  attachMediaElement(element: HTMLVideoElement | null): void;
  loadBlob(blob: Blob): Promise<MediaLoadInfo>;
  unload(): void;
  play(): Promise<void>;
  pause(): void;
  togglePlay(): Promise<void>;
  seek(seconds: number): void;
  setPlaybackRate(rate: number): void;
  setPitchSemitones(semitones: number): void;
  setEqSettings(eq: EqSettings): void;
  setLoop(loop: LoopRegion): void;
  getCurrentTime(): number;
  getDuration(): number;
  hasVideo(): boolean;
  getStretchMode(): StretchMode;
  getMediaElement(): HTMLVideoElement | null;
  getOriginalPcm(): { left: Float32Array; right: Float32Array; sampleRate: number } | null;
  setStemBuffers(
    stems: StoredProjectStems | null,
    mixer?: StemMixerState,
    guitarSubStems?: ComputedGuitarSplit | null,
  ): Promise<void>;
  setGuitarSubStems(
    subStems: ComputedGuitarSplit | null,
    mixer?: StemMixerState,
  ): Promise<void>;
  applyStemMixer(mixer: StemMixerState): Promise<void>;
  subscribeTime(listener: (time: number) => void): () => void;
  destroy(): void;
}

interface PitchPreservingMediaElement extends HTMLVideoElement {
  mozPreservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
}

export class HtmlMediaAudioEngine implements AudioEngineInterface {
  private mediaEl: PitchPreservingMediaElement | null = null;
  private objectUrl: string | null = null;
  private audioCtx: AudioContext | null = null;
  private dspChain: WebAudioDspChain | null = null;
  private mediaSourceNode: MediaElementAudioSourceNode | null = null;
  private stretchNode: StretchNode | null = null;

  private stretchMode: StretchMode = 'native';
  private loop: LoopRegion = { a: null, b: null, enabled: false };
  private playbackRate = 1;
  private pitchSemitones = 0;
  private eqSettings: EqSettings = createDefaultEqSettings();

  private wasmDuration = 0;
  private wasmPlaying = false;
  private wasmAnchorInputTime = 0;
  private wasmAnchorCtxTime = 0;
  private loadSequence = 0;

  private originalChannels: [Float32Array, Float32Array] | null = null;
  private decodedSampleRate = 44100;
  private activeStems: StoredProjectStems | null = null;
  private guitarSubStems: ComputedGuitarSplit | null = null;
  private stemMixer: StemMixerState = createDefaultStemMixerState();
  private usingStemBuffer = false;
  private stemSwapSeq = 0;

  private rafId: number | null = null;
  private lastUiTimeEmit = 0;
  private timeListeners = new Set<(time: number) => void>();
  private callbacks: AudioEngineCallbacks;
  private boundCleanup: (() => void) | null = null;

  constructor(callbacks: AudioEngineCallbacks = {}) {
    this.callbacks = callbacks;
  }

  subscribeTime(listener: (time: number) => void): () => void {
    this.timeListeners.add(listener);
    return () => {
      this.timeListeners.delete(listener);
    };
  }

  private emitTime(time: number, forceUi = false): void {
    for (const listener of this.timeListeners) {
      listener(time);
    }
    const now = performance.now();
    if (forceUi || now - this.lastUiTimeEmit >= 80) {
      this.lastUiTimeEmit = now;
      this.callbacks.onTimeUpdate?.(time);
    }
  }

  attachMediaElement(element: HTMLVideoElement | null): void {
    if (this.boundCleanup) {
      this.boundCleanup();
      this.boundCleanup = null;
    }

    this.mediaEl = element as PitchPreservingMediaElement | null;
    if (!this.mediaEl) return;

    const media = this.mediaEl;
    media.playsInline = true;
    media.preload = 'metadata';
    this.applyPitchLock(media);

    const handlePlay = () => {
      if (this.stretchMode !== 'native') return;
      this.callbacks.onPlayStateChange?.(true);
      this.startNativeMonitor();
    };
    const handlePause = () => {
      if (this.stretchMode !== 'native') return;
      this.callbacks.onPlayStateChange?.(false);
      this.stopMonitor();
      this.callbacks.onTimeUpdate?.(media.currentTime || 0);
    };
    const handleEnded = () => {
      if (this.stretchMode !== 'native') return;
      this.callbacks.onPlayStateChange?.(false);
      this.stopMonitor();
      this.callbacks.onEnded?.();
    };
    const handleTimeUpdate = () => {
      if (this.stretchMode !== 'native') return;
      this.enforceNativeLoop();
      this.callbacks.onTimeUpdate?.(media.currentTime || 0);
    };
    const handleError = () => {
      if (this.stretchMode !== 'native') return;
      if (media.error && this.objectUrl) {
        this.callbacks.onError?.('Browser could not decode this media format.');
      }
    };

    media.addEventListener('play', handlePlay);
    media.addEventListener('pause', handlePause);
    media.addEventListener('ended', handleEnded);
    media.addEventListener('timeupdate', handleTimeUpdate);
    media.addEventListener('error', handleError);

    this.boundCleanup = () => {
      media.removeEventListener('play', handlePlay);
      media.removeEventListener('pause', handlePause);
      media.removeEventListener('ended', handleEnded);
      media.removeEventListener('timeupdate', handleTimeUpdate);
      media.removeEventListener('error', handleError);
    };
  }

  private ensureAudioGraph(): { ctx: AudioContext; dspChain: WebAudioDspChain } | null {
    if (this.audioCtx && this.dspChain) {
      return { ctx: this.audioCtx, dspChain: this.dspChain };
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();
    const dspChain = new WebAudioDspChain(ctx);
    dspChain.applySettings(this.eqSettings);
    this.audioCtx = ctx;
    this.dspChain = dspChain;
    return { ctx, dspChain };
  }

  private applyPitchLock(media: PitchPreservingMediaElement): void {
    media.preservesPitch = true;
    media.mozPreservesPitch = true;
    media.webkitPreservesPitch = true;
    media.playbackRate = this.playbackRate;
  }

  private hasValidLoop(): boolean {
    return (
      this.loop.enabled &&
      this.loop.a !== null &&
      this.loop.b !== null &&
      this.loop.b > this.loop.a
    );
  }

  private enforceNativeLoop(): void {
    const media = this.mediaEl;
    if (!media) return;
    if (this.hasValidLoop() && media.currentTime >= this.loop.b!) {
      media.currentTime = this.loop.a!;
    }
  }

  private getWasmPlayhead(): number {
    if (!this.wasmPlaying || !this.audioCtx) {
      return this.wasmAnchorInputTime;
    }
    const elapsed = Math.max(0, this.audioCtx.currentTime - this.wasmAnchorCtxTime);
    let t = this.wasmAnchorInputTime + elapsed * this.playbackRate;
    if (this.hasValidLoop()) {
      const a = this.loop.a!;
      const b = this.loop.b!;
      if (t >= b) {
        t = a + ((t - a) % (b - a));
      }
    } else if (this.wasmDuration > 0 && t >= this.wasmDuration) {
      t = this.wasmDuration;
    }
    return t;
  }

  private commitWasmAnchor(inputTime: number, playing: boolean): void {
    this.wasmAnchorInputTime = inputTime;
    this.wasmAnchorCtxTime = this.audioCtx?.currentTime ?? 0;
    this.wasmPlaying = playing;
  }

  private syncWasmSchedule(active: boolean, inputTime: number): void {
    if (!this.stretchNode) return;
    const loopActive = this.hasValidLoop();
    void this.stretchNode.schedule({
      active,
      input: inputTime,
      rate: this.playbackRate,
      semitones: this.pitchSemitones,
      loopStart: loopActive ? this.loop.a! : 0,
      loopEnd: loopActive ? this.loop.b! : 0,
    });
  }

  private startNativeMonitor(): void {
    this.stopMonitor();
    const step = () => {
      const media = this.mediaEl;
      if (!media || media.paused || this.stretchMode !== 'native') {
        this.rafId = null;
        return;
      }
      this.enforceNativeLoop();
      this.emitTime(media.currentTime || 0, false);
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  private startWasmMonitor(): void {
    this.stopMonitor();
    const step = () => {
      if (!this.wasmPlaying || this.stretchMode !== 'wasm') {
        this.rafId = null;
        return;
      }

      const t = this.getWasmPlayhead();
      const loopActive = this.hasValidLoop();

      if (!loopActive && this.wasmDuration > 0 && t >= this.wasmDuration) {
        this.commitWasmAnchor(this.wasmDuration, false);
        this.syncWasmSchedule(false, this.wasmDuration);
        if (this.mediaEl) this.mediaEl.pause();
        this.stopMonitor();
        this.callbacks.onPlayStateChange?.(false);
        this.emitTime(this.wasmDuration, true);
        this.callbacks.onEnded?.();
        return;
      }

      // Gently keep muted video frame-synced without disturbing audio
      const media = this.mediaEl;
      if (media && this.hasVideo() && !media.paused) {
        if (Math.abs(media.currentTime - t) > 0.15) {
          media.currentTime = t;
        }
      }

      this.emitTime(t, false);
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  private stopMonitor(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private teardownStretchNode(): void {
    if (!this.stretchNode) return;
    const node = this.stretchNode;
    this.stretchNode = null;
    try {
      void node.schedule({ active: false }).catch(() => {});
      void node.dropBuffers().catch(() => {});
      node.disconnect();
    } catch {
      // Ignore cleanup errors on already-disposed nodes
    }
  }

  async loadBlob(blob: Blob): Promise<MediaLoadInfo> {
    const media = this.mediaEl;
    if (!media) {
      throw new Error('Media element is not mounted.');
    }

    const token = ++this.loadSequence;
    this.pause();
    this.stopMonitor();
    this.teardownStretchNode();
    this.originalChannels = null;
    this.revokeObjectUrl();

    const url = URL.createObjectURL(blob);
    this.objectUrl = url;

    const mediaInfo = await new Promise<{ duration: number; hasVideo: boolean }>(
      (resolve, reject) => {
        const onLoaded = () => {
          cleanup();
          resolve({
            duration: Number.isFinite(media.duration) ? media.duration : 0,
            hasVideo: media.videoWidth > 0 && media.videoHeight > 0,
          });
        };
        const onErr = () => {
          cleanup();
          reject(new Error('Unable to load audio/video file in this browser.'));
        };
        const cleanup = () => {
          media.removeEventListener('loadedmetadata', onLoaded);
          media.removeEventListener('error', onErr);
        };

        media.addEventListener('loadedmetadata', onLoaded);
        media.addEventListener('error', onErr);
        media.src = url;
        media.load();
      },
    );

    if (token !== this.loadSequence) {
      throw new Error('Media load superseded.');
    }

    const graph = this.ensureAudioGraph();
    if (graph) {
      try {
        const arrayBuffer = await blob.arrayBuffer();
        const audioBuffer = await graph.ctx.decodeAudioData(arrayBuffer);
        if (token !== this.loadSequence) {
          throw new Error('Media load superseded.');
        }

        const channels: Float32Array[] = [];
        for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
          channels.push(audioBuffer.getChannelData(c));
        }
        const ch0 = channels[0] ?? new Float32Array(0);
        const ch1 = channels[1] ?? ch0;
        this.originalChannels = [new Float32Array(ch0), new Float32Array(ch1)];
        this.decodedSampleRate = audioBuffer.sampleRate;
        this.activeStems = null;
        this.guitarSubStems = null;
        this.stemMixer = createDefaultStemMixerState();
        this.usingStemBuffer = false;
        const decodedPeaks = downsampleChannelData(channels, DEFAULT_BAR_COUNT);

        SignalsmithStretch.moduleUrl = new URL(
          './signalsmith-stretch-worklet.js',
          document.baseURI,
        ).href;
        const stretchPromise = SignalsmithStretch(graph.ctx, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        const timeoutPromise = new Promise<never>((_, reject) => {
          window.setTimeout(() => reject(new Error('WASM stretch init timeout')), 5000);
        });
        const stretchNode = await Promise.race([stretchPromise, timeoutPromise]);

        if (token !== this.loadSequence) {
          try {
            stretchNode.disconnect();
          } catch {
            // Ignore
          }
          throw new Error('Media load superseded.');
        }

        const transferChannels = channels.map((ch) => new Float32Array(ch));
        await stretchNode.addBuffers(
          transferChannels,
          transferChannels.map((ch) => ch.buffer),
        );

        stretchNode.onprocessorerror = (ev) => {
          console.error('[EarLab] WASM AudioWorklet error:', ev);
        };
        stretchNode.connect(graph.dspChain.input);
        this.stretchNode = stretchNode;
        this.stretchMode = 'wasm';
        this.wasmDuration = audioBuffer.duration || mediaInfo.duration;
        this.commitWasmAnchor(0, false);
        this.syncWasmSchedule(false, 0);

        // Mute HTML video so only the WASM + EQ DSP chain outputs audio
        media.muted = true;
        media.playbackRate = this.playbackRate;

        return {
          duration: this.wasmDuration,
          hasVideo: mediaInfo.hasVideo,
          stretchMode: 'wasm',
          decodedPeaks,
          sampleRate: audioBuffer.sampleRate,
          channels: audioBuffer.numberOfChannels,
        };
      } catch (err) {
        if (err instanceof Error && err.message === 'Media load superseded.') {
          throw err;
        }
        console.warn('[EarLab] WASM stretch init failed, falling back to native:', err);
        this.teardownStretchNode();
      }
    }

    // Native fallback mode (routes through Web Audio DSP chain if AudioContext is available)
    this.stretchMode = 'native';
    this.wasmDuration = mediaInfo.duration;
    this.wasmPlaying = false;
    media.muted = false;
    this.applyPitchLock(media);

    if (graph && !this.mediaSourceNode) {
      try {
        this.mediaSourceNode = graph.ctx.createMediaElementSource(media);
        this.mediaSourceNode.connect(graph.dspChain.input);
      } catch {
        // If createMediaElementSource fails, native audio plays directly
      }
    }

    return {
      duration: mediaInfo.duration,
      hasVideo: mediaInfo.hasVideo,
      stretchMode: 'native',
    };
  }

  private revokeObjectUrl(): void {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }

  unload(): void {
    this.loadSequence++;
    this.stemSwapSeq++;
    this.pause();
    this.stopMonitor();
    this.teardownStretchNode();
    this.originalChannels = null;
    this.activeStems = null;
    this.guitarSubStems = null;
    this.usingStemBuffer = false;
    this.wasmDuration = 0;
    this.wasmPlaying = false;
    this.wasmAnchorInputTime = 0;
    this.stretchMode = 'native';

    if (this.mediaEl) {
      this.mediaEl.removeAttribute('src');
      this.mediaEl.load();
    }
    this.revokeObjectUrl();
  }

  async play(): Promise<void> {
    if (!this.mediaEl || !this.objectUrl) return;
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    if (this.stretchMode === 'wasm' && this.stretchNode) {
      let startAt = this.wasmAnchorInputTime;
      if (!this.hasValidLoop() && this.wasmDuration > 0 && startAt >= this.wasmDuration - 0.02) {
        startAt = 0;
      }
      this.commitWasmAnchor(startAt, true);
      this.syncWasmSchedule(true, startAt);

      if (this.hasVideo()) {
        this.mediaEl.muted = true;
        this.mediaEl.playbackRate = this.playbackRate;
        this.mediaEl.currentTime = startAt;
        void this.mediaEl.play().catch(() => {});
      }

      this.callbacks.onPlayStateChange?.(true);
      this.startWasmMonitor();
      return;
    }

    this.applyPitchLock(this.mediaEl);
    await this.mediaEl.play();
  }

  pause(): void {
    if (this.stretchMode === 'wasm' && this.stretchNode) {
      const nowT = this.getWasmPlayhead();
      this.commitWasmAnchor(nowT, false);
      this.syncWasmSchedule(false, nowT);
      this.mediaEl?.pause();
      this.stopMonitor();
      this.callbacks.onPlayStateChange?.(false);
      this.emitTime(nowT, true);
      return;
    }

    this.mediaEl?.pause();
    if (this.mediaEl) {
      this.emitTime(this.mediaEl.currentTime || 0, true);
    }
  }

  async togglePlay(): Promise<void> {
    if (!this.mediaEl || !this.objectUrl) return;
    if (this.stretchMode === 'wasm') {
      if (this.wasmPlaying) {
        this.pause();
      } else {
        await this.play();
      }
      return;
    }

    if (this.mediaEl.paused) {
      await this.play();
    } else {
      this.pause();
    }
  }

  seek(seconds: number): void {
    if (!this.mediaEl || !this.objectUrl) return;
    const dur = this.getDuration();
    const clamped = dur > 0 ? clamp(seconds, 0, dur) : Math.max(0, seconds);

    if (this.stretchMode === 'wasm' && this.stretchNode) {
      this.commitWasmAnchor(clamped, this.wasmPlaying);
      this.syncWasmSchedule(this.wasmPlaying, clamped);
      if (this.hasVideo()) {
        this.mediaEl.currentTime = clamped;
      }
      this.emitTime(clamped, true);
      return;
    }

    this.mediaEl.currentTime = clamped;
    this.emitTime(clamped, true);
  }

  setPlaybackRate(rate: number): void {
    const nextRate = clamp(rate, 0.25, 1.5);
    if (this.stretchMode === 'wasm' && this.stretchNode) {
      const cur = this.getWasmPlayhead();
      this.playbackRate = nextRate;
      this.commitWasmAnchor(cur, this.wasmPlaying);
      this.syncWasmSchedule(this.wasmPlaying, cur);
      if (this.mediaEl && this.hasVideo()) {
        this.mediaEl.playbackRate = nextRate;
      }
      return;
    }

    this.playbackRate = nextRate;
    if (this.mediaEl) {
      this.applyPitchLock(this.mediaEl);
    }
  }

  setPitchSemitones(semitones: number): void {
    const nextPitch = clamp(Math.round(semitones), -12, 12);
    if (this.stretchMode === 'wasm' && this.stretchNode) {
      const cur = this.getWasmPlayhead();
      this.pitchSemitones = nextPitch;
      this.commitWasmAnchor(cur, this.wasmPlaying);
      this.syncWasmSchedule(this.wasmPlaying, cur);
      return;
    }
    this.pitchSemitones = nextPitch;
  }

  setEqSettings(eq: EqSettings): void {
    this.eqSettings = eq;
    this.dspChain?.applySettings(eq);
  }

  setLoop(loop: LoopRegion): void {
    if (this.stretchMode === 'wasm' && this.stretchNode) {
      const cur = this.getWasmPlayhead();
      this.loop = { ...loop };
      this.commitWasmAnchor(cur, this.wasmPlaying);
      this.syncWasmSchedule(this.wasmPlaying, cur);
      return;
    }
    this.loop = { ...loop };
  }

  getCurrentTime(): number {
    if (this.stretchMode === 'wasm') {
      return this.getWasmPlayhead();
    }
    return this.mediaEl?.currentTime ?? 0;
  }

  getDuration(): number {
    if (this.stretchMode === 'wasm' && this.wasmDuration > 0) {
      return this.wasmDuration;
    }
    const dur = this.mediaEl?.duration ?? 0;
    return Number.isFinite(dur) ? dur : 0;
  }

  hasVideo(): boolean {
    if (!this.mediaEl) return false;
    return this.mediaEl.videoWidth > 0 && this.mediaEl.videoHeight > 0;
  }

  getStretchMode(): StretchMode {
    return this.stretchMode;
  }

  getMediaElement(): HTMLVideoElement | null {
    return this.mediaEl;
  }

  getOriginalPcm(): { left: Float32Array; right: Float32Array; sampleRate: number } | null {
    if (!this.originalChannels) return null;
    return {
      left: this.originalChannels[0],
      right: this.originalChannels[1],
      sampleRate: this.decodedSampleRate,
    };
  }

  async setStemBuffers(
    stems: StoredProjectStems | null,
    mixer?: StemMixerState,
    guitarSubStems?: ComputedGuitarSplit | null,
  ): Promise<void> {
    this.activeStems = stems;
    this.guitarSubStems = guitarSubStems ?? null;
    if (mixer) {
      this.stemMixer = mixer;
    }
    await this.applyStemMixer(this.stemMixer);
  }

  async setGuitarSubStems(
    subStems: ComputedGuitarSplit | null,
    mixer?: StemMixerState,
  ): Promise<void> {
    this.guitarSubStems = subStems;
    await this.applyStemMixer(mixer ?? this.stemMixer);
  }

  async applyStemMixer(mixer: StemMixerState): Promise<void> {
    this.stemMixer = mixer;
    if (
      !this.stretchNode ||
      this.stretchMode !== 'wasm' ||
      !this.originalChannels
    ) {
      return;
    }

    const gains = getEffectiveStemGains(mixer);
    const subGains = getEffectiveGuitarSubGains(mixer);
    const canApplySubSplit = Boolean(subGains && this.guitarSubStems);
    const shouldUseOriginal =
      !this.activeStems || isUnityStemMix(gains, canApplySubSplit ? mixer : undefined);
    if (shouldUseOriginal && !this.usingStemBuffer) {
      return;
    }

    const swapSeq = ++this.stemSwapSeq;
    const guitarSubOverride =
      canApplySubSplit && subGains && this.guitarSubStems
        ? {
            subA: this.guitarSubStems.subA,
            subB: this.guitarSubStems.subB,
            gainA: subGains.subA,
            gainB: subGains.subB,
          }
        : null;

    const [bufL, bufR]: [Float32Array, Float32Array] = shouldUseOriginal
      ? [
          new Float32Array(this.originalChannels[0]),
          new Float32Array(this.originalChannels[1]),
        ]
      : mixStemsIntoBaseBuffer(
          this.originalChannels,
          this.activeStems!,
          gains,
          this.decodedSampleRate,
          guitarSubOverride,
        );

    const wasPlaying = this.wasmPlaying;
    const playhead = this.getWasmPlayhead();

    this.stretchNode.dropBuffers();
    await this.stretchNode.addBuffers([bufL, bufR], [bufL.buffer, bufR.buffer]);

    if (swapSeq !== this.stemSwapSeq || !this.stretchNode) {
      return;
    }

    this.usingStemBuffer = !shouldUseOriginal;
    this.commitWasmAnchor(playhead, wasPlaying);
    this.syncWasmSchedule(wasPlaying, playhead);
  }

  destroy(): void {
    this.unload();
    if (this.boundCleanup) {
      this.boundCleanup();
      this.boundCleanup = null;
    }
    this.mediaSourceNode?.disconnect();
    this.mediaSourceNode = null;
    this.dspChain?.disconnect();
    this.dspChain = null;
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.mediaEl = null;
  }
}
