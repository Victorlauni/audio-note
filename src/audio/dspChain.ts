import { clamp } from '../utils/time';
import { EQ_BAND_FREQS, createDefaultEqSettings, type EqSettings } from './eqPresets';

/**
 * Zero-latency Web Audio filter + 5-band EQ + soft limiter chain.
 * Smoothly ramps parameter updates to avoid clicks and pops.
 */
export class WebAudioDspChain {
  readonly input: GainNode;
  private readonly ctx: AudioContext;
  private readonly hpf: BiquadFilterNode;
  private readonly lpf: BiquadFilterNode;
  private readonly eqFilters: BiquadFilterNode[];
  private readonly limiter: DynamicsCompressorNode;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.input.gain.value = 1;

    this.hpf = ctx.createBiquadFilter();
    this.hpf.type = 'highpass';
    this.hpf.Q.value = 0.707;
    this.hpf.frequency.value = 10;

    this.lpf = ctx.createBiquadFilter();
    this.lpf.type = 'lowpass';
    this.lpf.Q.value = 0.707;
    this.lpf.frequency.value = Math.min(22000, ctx.sampleRate * 0.48);

    this.eqFilters = EQ_BAND_FREQS.map((freq, index) => {
      const filter = ctx.createBiquadFilter();
      if (index === 0) {
        filter.type = 'lowshelf';
      } else if (index === EQ_BAND_FREQS.length - 1) {
        filter.type = 'highshelf';
      } else {
        filter.type = 'peaking';
        filter.Q.value = 1.1;
      }
      filter.frequency.value = freq;
      filter.gain.value = 0;
      return filter;
    });

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1;
    this.limiter.knee.value = 3;
    this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.15;

    // Connect chain: input -> hpf -> lpf -> eq[0..4] -> limiter -> destination
    this.input.connect(this.hpf);
    this.hpf.connect(this.lpf);
    let prev: AudioNode = this.lpf;
    for (const band of this.eqFilters) {
      prev.connect(band);
      prev = band;
    }
    prev.connect(this.limiter);
    this.limiter.connect(ctx.destination);

    this.applySettings(createDefaultEqSettings());
  }

  applySettings(settings: EqSettings): void {
    const now = this.ctx.currentTime;
    const nyquistSafe = Math.min(22000, this.ctx.sampleRate * 0.48);
    const tau = 0.015;

    if (!settings.enabled) {
      this.hpf.frequency.setTargetAtTime(10, now, tau);
      this.lpf.frequency.setTargetAtTime(nyquistSafe, now, tau);
      for (const band of this.eqFilters) {
        band.gain.setTargetAtTime(0, now, tau);
      }
      return;
    }

    const hpfTarget = settings.hpfEnabled ? clamp(settings.hpfFreq, 20, 1000) : 10;
    const lpfTarget = settings.lpfEnabled
      ? clamp(settings.lpfFreq, 1000, Math.min(20000, nyquistSafe))
      : nyquistSafe;

    this.hpf.frequency.setTargetAtTime(hpfTarget, now, tau);
    this.lpf.frequency.setTargetAtTime(lpfTarget, now, tau);

    for (let i = 0; i < this.eqFilters.length; i++) {
      const gainDb = clamp(settings.bands[i] ?? 0, -12, 12);
      this.eqFilters[i].gain.setTargetAtTime(gainDb, now, tau);
    }
  }

  disconnect(): void {
    try {
      this.input.disconnect();
      this.hpf.disconnect();
      this.lpf.disconnect();
      for (const band of this.eqFilters) {
        band.disconnect();
      }
      this.limiter.disconnect();
    } catch {
      // Ignore already-disconnected nodes
    }
  }
}
