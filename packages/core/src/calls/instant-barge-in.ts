/**
 * Energy-based voice activity detector for instant barge-in during assistant playback.
 *
 * Unlike the transcript-based barge-in that waits for interim words, this detects speech
 * energy in real time and triggers the moment the user starts speaking. It relies on the
 * browser's echo cancellation to filter out the assistant's audio, so a sustained spike
 * above the threshold indicates the user, not the speaker.
 *
 * The detector requires a short sustained-speech window (a few consecutive frames above
 * threshold) to avoid false triggers from brief noise bursts or echo artifacts.
 */

/** RMS threshold for detecting speech; higher than the endpoint VAD to account for echo residue. */
export const BARGE_IN_RMS_THRESHOLD = 0.055;

/** Milliseconds between energy samples. */
export const BARGE_IN_SAMPLE_INTERVAL_MS = 50;

/** Consecutive speech frames required before triggering (100ms = 2 frames at 50ms interval). */
export const BARGE_IN_SUSTAINED_FRAMES = 2;

export type InstantBargeInOptions = {
  threshold?: number;
  sustainedFrames?: number;
  sampleIntervalMs?: number;
};

export type InstantBargeInMonitor = {
  /** Starts monitoring the given microphone stream for speech energy. */
  start(stream: MediaStream): boolean;
  /** Stops monitoring and releases resources. */
  stop(): void;
  /** True when actively monitoring. */
  readonly active: boolean;
};

/**
 * Creates an instant barge-in monitor that fires `onBargeIn` when sustained speech
 * is detected over the echo-cancelled microphone.
 *
 * @param onBargeIn Called once when barge-in is detected; not called again until restarted.
 */
export function createInstantBargeIn(
  onBargeIn: () => void,
  {
    threshold = BARGE_IN_RMS_THRESHOLD,
    sustainedFrames = BARGE_IN_SUSTAINED_FRAMES,
    sampleIntervalMs = BARGE_IN_SAMPLE_INTERVAL_MS,
  }: InstantBargeInOptions = {},
): InstantBargeInMonitor {
  let audioContext: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let consecutiveSpeechFrames = 0;
  let fired = false;

  const stop = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (audioContext) {
      void audioContext.close().catch(() => undefined);
      audioContext = null;
    }
    consecutiveSpeechFrames = 0;
    fired = false;
  };

  const start = (stream: MediaStream): boolean => {
    stop();
    fired = false;

    const Ctor = audioContextCtor();
    if (!Ctor) return false;

    try {
      const ctx = new Ctor();
      audioContext = ctx;

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);

      if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);

      const data = new Uint8Array(analyser.fftSize);

      timer = setInterval(() => {
        if (fired || ctx.state !== "running") return;

        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const sample of data) {
          const n = (sample - 128) / 128;
          sum += n * n;
        }
        const rms = Math.sqrt(sum / data.length);
        const isSpeech = rms > threshold;

        if (isSpeech) {
          consecutiveSpeechFrames += 1;
          if (consecutiveSpeechFrames >= sustainedFrames) {
            fired = true;
            onBargeIn();
          }
        } else {
          consecutiveSpeechFrames = 0;
        }
      }, sampleIntervalMs);

      return true;
    } catch {
      stop();
      return false;
    }
  };

  return {
    start,
    stop,
    get active() {
      return timer !== null && !fired;
    },
  };
}

/** Computes the RMS energy level from time-domain audio data (0-255 byte values). */
export function computeRms(data: Uint8Array): number {
  let sum = 0;
  for (const sample of data) {
    const n = (sample - 128) / 128;
    sum += n * n;
  }
  return Math.sqrt(sum / data.length);
}

function audioContextCtor(): (new () => AudioContext) | undefined {
  if (typeof AudioContext === "function") return AudioContext;
  if (typeof window === "undefined") return undefined;
  const host = window as Window & { webkitAudioContext?: typeof AudioContext };
  return host.webkitAudioContext;
}
