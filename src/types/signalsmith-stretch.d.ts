declare module 'signalsmith-stretch' {
  export interface StretchScheduleOptions {
    outputTime?: number;
    active?: boolean;
    input?: number;
    rate?: number;
    semitones?: number;
    tonalityHz?: number;
    formantSemitones?: number;
    formantCompensation?: boolean;
    formantBaseHz?: number;
    loopStart?: number;
    loopEnd?: number;
  }

  export interface StretchNode extends AudioWorkletNode {
    inputTime: number;
    addBuffers(sampleBuffers: Float32Array[], transfer?: Transferable[]): Promise<number>;
    dropBuffers(toSeconds?: number): Promise<{ start: number; end: number }>;
    schedule(options: StretchScheduleOptions, adjustPrevious?: boolean): Promise<unknown>;
    start(
      when?: number | StretchScheduleOptions,
      offset?: number,
      duration?: number,
      rate?: number,
      semitones?: number,
    ): Promise<unknown>;
    stop(when?: number): Promise<unknown>;
    latency(): Promise<number>;
    setUpdateInterval(seconds: number, callback?: (inputTime: number) => void): Promise<void>;
    configure(config: {
      blockMs?: number | null;
      intervalMs?: number;
      splitComputation?: boolean;
      preset?: 'default' | 'cheaper';
    }): Promise<void>;
  }

  export interface SignalsmithStretchFactory {
    (audioContext: AudioContext, channelOptions?: AudioWorkletNodeOptions): Promise<StretchNode>;
    moduleUrl?: string;
  }

  const SignalsmithStretch: SignalsmithStretchFactory;
  export default SignalsmithStretch;
}
