/**
 * Clean-room local microphone volume + spectral formant lip-sync estimator.
 *
 * Honest scope (`AGENTS.md §5`): estimates mouth openness from RMS energy and
 * mouth width/roundness hints from low/mid/high spectral band ratios; this is
 * acoustic envelope shaping, not full ASR phoneme recognition.
 */
import { clampNumber } from "./bezierWarp";

export type AudioVowelHint = "rest" | "a" | "i" | "u" | "e" | "o";

export interface AudioLipSyncEstimate {
  volume: number;
  mouthOpen: number;
  mouthForm: number;
  vowelHint: AudioVowelHint;
}

export function computeRmsVolume(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (Number.isFinite(s)) sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Computes mouth openness and spectral shape hint from float PCM (`[-1, 1]`) and
 * magnitude FFT bins (`[0..255]` Uint8Array or normalized floats).
 */
export function estimateMouthFromAudio(
  samples: ArrayLike<number>,
  spectrumBins: ArrayLike<number>,
  sampleRate = 48000,
  fftSize = 1024,
  gain = 1.4,
  noiseGate = 0.015,
): AudioLipSyncEstimate {
  const rms = computeRmsVolume(samples);
  const safeGain = clampNumber(gain, 0.2, 5);
  const gate = clampNumber(noiseGate, 0, 0.2);
  if (rms <= gate) {
    return { volume: rms, mouthOpen: 0, mouthForm: 0, vowelHint: "rest" };
  }

  const effective = Math.max(0, rms - gate) * safeGain * 5.2;
  const mouthOpen = clampNumber(Math.pow(effective, 0.78), 0, 1);

  const binHz = sampleRate / Math.max(64, fftSize);
  let low = 0;
  let mid = 0;
  let high = 0;

  for (let i = 0; i < spectrumBins.length; i++) {
    const mag = Math.max(0, spectrumBins[i] || 0);
    const hz = i * binHz;
    if (hz >= 180 && hz < 700) low += mag;
    else if (hz >= 700 && hz < 1800) mid += mag;
    else if (hz >= 1800 && hz < 4000) high += mag;
  }

  const total = low + mid + high;
  if (total <= 1e-6) {
    return { volume: rms, mouthOpen, mouthForm: 0, vowelHint: mouthOpen > 0.25 ? "a" : "rest" };
  }

  const lowR = low / total;
  const midR = mid / total;
  const highR = high / total;

  // High-frequency spread suggests wider smile/E/I; low-frequency dominant suggests rounded U/O.
  const mouthForm = clampNumber((highR - lowR) * 1.65, -0.85, 0.85);
  let vowelHint: AudioVowelHint = "a";
  if (mouthOpen < 0.14) vowelHint = "rest";
  else if (lowR > 0.56 && mouthOpen < 0.55) vowelHint = "u";
  else if (lowR > 0.45 && midR > 0.25 && highR < 0.22) vowelHint = "o";
  else if (highR > 0.42 && mouthOpen < 0.52) vowelHint = "i";
  else if (midR > 0.34 && highR > 0.26) vowelHint = "e";

  return { volume: rms, mouthOpen, mouthForm, vowelHint };
}

export class MicLipSyncController {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private timeBuf: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(1024 * 4));
  private freqBuf: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(512));
  private running = false;

  get isRunning(): boolean {
    return this.running;
  }

  async start(): Promise<{ ok: boolean; error?: string }> {
    if (this.running) return { ok: true };
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof AudioContext === "undefined"
    ) {
      return { ok: false, error: "이 브라우저/환경에서는 마이크 오디오 API를 사용할 수 없습니다." };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      const ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.45;
      source.connect(analyser);

      this.stream = stream;
      this.ctx = ctx;
      this.analyser = analyser;
      this.timeBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.running = true;
      return { ok: true };
    } catch (err) {
      this.stop();
      return {
        ok: false,
        error: err instanceof Error ? err.message : "마이크 권한을 가져오지 못했습니다.",
      };
    }
  }

  sample(gain = 1.4): AudioLipSyncEstimate {
    if (!this.running || !this.analyser || !this.ctx) {
      return { volume: 0, mouthOpen: 0, mouthForm: 0, vowelHint: "rest" };
    }
    this.analyser.getFloatTimeDomainData(this.timeBuf);
    this.analyser.getByteFrequencyData(this.freqBuf);
    return estimateMouthFromAudio(
      this.timeBuf,
      this.freqBuf,
      this.ctx.sampleRate,
      this.analyser.fftSize,
      gain,
    );
  }

  stop(): void {
    this.running = false;
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
  }
}
