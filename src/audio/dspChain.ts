import { clamp } from '../utils/time';
import { MAX_EQ_BANDS, createDefaultEqSettings, type EqSettings } from './eqPresets';

/**
 * Zero-latency Web Audio filter + up-to-8-band parametric EQ + soft limiter chain.
 * Pre-allocates all MAX_EQ_BANDS BiquadFilterNodes in series so adding/removing bands
 * never disconnects audio nodes or introduces clicks.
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

    this.eqFilters = Array.from({ length: MAX_EQ_BANDS }, () => {
      const filter = ctx.createBiquadFilter();
      filter.type = 'peaking';
      filter.frequency.value = 1000;
      filter.Q.value = 1.1;
      filter.gain.value = 0;
      return filter;
    });

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1;
    this.limiter.knee.value = 3;
    this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.15;

    // Connect chain: input -> hpf -> lpf -> eq[0..7] -> limiter -> destination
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
      for (const filter of this.eqFilters) {
        filter.gain.setTargetAtTime(0, now, tau);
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
      const filter = this.eqFilters[i];
      const band = settings.bands[i];
      if (band && band.enabled) {
        if (filter.type !== band.type) {
          filter.type = band.type;
        }
        filter.frequency.setTargetAtTime(clamp(band.freq, 20, nyquistSafe), now, tau);
        filter.Q.setTargetAtTime(clamp(band.q, 0.3, 12), now, tau);
        filter.gain.setTargetAtTime(clamp(band.gain, -12, 12), now, tau);
      } else {
        filter.gain.setTargetAtTime(0, now, tau);
      }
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
