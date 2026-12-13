import type { LoopRegion } from '../types/project';

/** Track identifier reserved for future multi-stem AI separation (e.g. vocals, guitar, bass, drums). */
export type StemTrackId = 'mix';

export interface MediaLoadInfo {
  duration: number;
  hasVideo: boolean;
}

export interface AudioEngineCallbacks {
  onTimeUpdate?: (time: number) => void;
  onPlayStateChange?: (isPlaying: boolean) => void;
  onEnded?: () => void;
  onError?: (message: string) => void;
}

/**
 * Extensible playback engine contract.
 * v1 wraps HTMLMediaElement with pitch-preserving speed control;
 * future WASM stem/time-stretch engines can implement this same interface.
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
  setLoop(loop: LoopRegion): void;
  getCurrentTime(): number;
  getDuration(): number;
  hasVideo(): boolean;
  getMediaElement(): HTMLVideoElement | null;
  destroy(): void;
}

interface PitchPreservingMediaElement extends HTMLVideoElement {
  mozPreservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
}

export class HtmlMediaAudioEngine implements AudioEngineInterface {
  private mediaEl: PitchPreservingMediaElement | null = null;
  private objectUrl: string | null = null;
  private loop: LoopRegion = { a: null, b: null, enabled: false };
  private playbackRate = 1;
  private rafId: number | null = null;
  private callbacks: AudioEngineCallbacks;
  private boundCleanup: (() => void) | null = null;

  constructor(callbacks: AudioEngineCallbacks = {}) {
    this.callbacks = callbacks;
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
      this.callbacks.onPlayStateChange?.(true);
      this.startLoopMonitor();
    };
    const handlePause = () => {
      this.callbacks.onPlayStateChange?.(false);
      this.stopLoopMonitor();
      this.callbacks.onTimeUpdate?.(media.currentTime || 0);
    };
    const handleEnded = () => {
      this.callbacks.onPlayStateChange?.(false);
      this.stopLoopMonitor();
      this.callbacks.onEnded?.();
    };
    const handleTimeUpdate = () => {
      this.enforceLoop();
      this.callbacks.onTimeUpdate?.(media.currentTime || 0);
    };
    const handleError = () => {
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

  private applyPitchLock(media: PitchPreservingMediaElement): void {
    media.preservesPitch = true;
    media.mozPreservesPitch = true;
    media.webkitPreservesPitch = true;
    media.playbackRate = this.playbackRate;
  }

  private enforceLoop(): void {
    const media = this.mediaEl;
    if (!media) return;
    const { a, b, enabled } = this.loop;
    if (enabled && a !== null && b !== null && b > a && media.currentTime >= b) {
      media.currentTime = a;
    }
  }

  private startLoopMonitor(): void {
    this.stopLoopMonitor();
    const step = () => {
      const media = this.mediaEl;
      if (!media || media.paused) {
        this.rafId = null;
        return;
      }
      this.enforceLoop();
      this.callbacks.onTimeUpdate?.(media.currentTime || 0);
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  private stopLoopMonitor(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  loadBlob(blob: Blob): Promise<MediaLoadInfo> {
    const media = this.mediaEl;
    if (!media) {
      return Promise.reject(new Error('Media element is not mounted.'));
    }

    this.pause();
    this.revokeObjectUrl();

    const url = URL.createObjectURL(blob);
    this.objectUrl = url;

    return new Promise<MediaLoadInfo>((resolve, reject) => {
      const onLoaded = () => {
        cleanup();
        this.applyPitchLock(media);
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
    });
  }

  private revokeObjectUrl(): void {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }

  unload(): void {
    this.pause();
    this.stopLoopMonitor();
    if (this.mediaEl) {
      this.mediaEl.removeAttribute('src');
      this.mediaEl.load();
    }
    this.revokeObjectUrl();
  }

  async play(): Promise<void> {
    if (!this.mediaEl || !this.objectUrl) return;
    this.applyPitchLock(this.mediaEl);
    await this.mediaEl.play();
  }

  pause(): void {
    if (!this.mediaEl) return;
    this.mediaEl.pause();
  }

  async togglePlay(): Promise<void> {
    if (!this.mediaEl || !this.objectUrl) return;
    if (this.mediaEl.paused) {
      await this.play();
    } else {
      this.pause();
    }
  }

  seek(seconds: number): void {
    if (!this.mediaEl || !this.objectUrl) return;
    const dur = this.getDuration();
    const clamped = dur > 0 ? Math.max(0, Math.min(dur, seconds)) : Math.max(0, seconds);
    this.mediaEl.currentTime = clamped;
    this.callbacks.onTimeUpdate?.(clamped);
  }

  setPlaybackRate(rate: number): void {
    this.playbackRate = Math.max(0.25, Math.min(1.5, rate));
    if (this.mediaEl) {
      this.applyPitchLock(this.mediaEl);
    }
  }

  setLoop(loop: LoopRegion): void {
    this.loop = { ...loop };
  }

  getCurrentTime(): number {
    return this.mediaEl?.currentTime ?? 0;
  }

  getDuration(): number {
    const dur = this.mediaEl?.duration ?? 0;
    return Number.isFinite(dur) ? dur : 0;
  }

  hasVideo(): boolean {
    if (!this.mediaEl) return false;
    return this.mediaEl.videoWidth > 0 && this.mediaEl.videoHeight > 0;
  }

  getMediaElement(): HTMLVideoElement | null {
    return this.mediaEl;
  }

  destroy(): void {
    this.unload();
    if (this.boundCleanup) {
      this.boundCleanup();
      this.boundCleanup = null;
    }
    this.mediaEl = null;
  }
}
