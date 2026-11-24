import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BARGE_IN_RMS_THRESHOLD,
  BARGE_IN_SAMPLE_INTERVAL_MS,
  BARGE_IN_SUSTAINED_FRAMES,
  computeRms,
  createInstantBargeIn,
} from "./instant-barge-in.js";

function createMockAnalyser() {
  let mockData = new Uint8Array(2048).fill(128);
  return {
    analyser: {
      fftSize: 2048,
      getByteTimeDomainData: (data: Uint8Array) => {
        data.set(mockData);
      },
    },
    setLevel: (rms: number) => {
      const amplitude = Math.round(rms * 128);
      mockData = new Uint8Array(2048).fill(128 + amplitude);
    },
    setSilence: () => {
      mockData = new Uint8Array(2048).fill(128);
    },
  };
}

function createMockAudioContext(mockAnalyser: ReturnType<typeof createMockAnalyser>) {
  return class MockAudioContext {
    state = "running";
    createMediaStreamSource() {
      return { connect: vi.fn() };
    }
    createAnalyser() {
      return mockAnalyser.analyser;
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  };
}

describe("instant barge-in", () => {
  describe("computeRms", () => {
    it("returns 0 for silence (all 128)", () => {
      const data = new Uint8Array(2048).fill(128);
      expect(computeRms(data)).toBe(0);
    });

    it("returns positive value for non-silent audio", () => {
      const data = new Uint8Array(2048);
      for (let i = 0; i < data.length; i++) {
        data[i] = i % 2 === 0 ? 160 : 96;
      }
      expect(computeRms(data)).toBeGreaterThan(0);
    });

    it("returns higher value for louder audio", () => {
      const quiet = new Uint8Array(2048);
      const loud = new Uint8Array(2048);
      for (let i = 0; i < quiet.length; i++) {
        quiet[i] = i % 2 === 0 ? 140 : 116;
        loud[i] = i % 2 === 0 ? 200 : 56;
      }
      expect(computeRms(loud)).toBeGreaterThan(computeRms(quiet));
    });
  });

  describe("createInstantBargeIn", () => {
    let mockAnalyser: ReturnType<typeof createMockAnalyser>;
    let MockAudioContext: ReturnType<typeof createMockAudioContext>;
    const mockStream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;

    beforeEach(() => {
      vi.useFakeTimers();
      mockAnalyser = createMockAnalyser();
      MockAudioContext = createMockAudioContext(mockAnalyser);
      vi.stubGlobal("AudioContext", MockAudioContext);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it("fires when sustained speech is detected", () => {
      const onBargeIn = vi.fn();
      const monitor = createInstantBargeIn(onBargeIn);

      monitor.start(mockStream);
      expect(monitor.active).toBe(true);

      mockAnalyser.setLevel(BARGE_IN_RMS_THRESHOLD + 0.02);
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * BARGE_IN_SUSTAINED_FRAMES);

      expect(onBargeIn).toHaveBeenCalledTimes(1);
      expect(monitor.active).toBe(false);
    });

    it("does not fire for brief noise", () => {
      const onBargeIn = vi.fn();
      const monitor = createInstantBargeIn(onBargeIn);

      monitor.start(mockStream);

      mockAnalyser.setLevel(BARGE_IN_RMS_THRESHOLD + 0.02);
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS);

      mockAnalyser.setSilence();
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * BARGE_IN_SUSTAINED_FRAMES);

      expect(onBargeIn).not.toHaveBeenCalled();
    });

    it("does not fire for audio below threshold", () => {
      const onBargeIn = vi.fn();
      const monitor = createInstantBargeIn(onBargeIn);

      monitor.start(mockStream);

      mockAnalyser.setLevel(BARGE_IN_RMS_THRESHOLD - 0.02);
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * BARGE_IN_SUSTAINED_FRAMES * 2);

      expect(onBargeIn).not.toHaveBeenCalled();
    });

    it("stops monitoring when stop() is called", () => {
      const onBargeIn = vi.fn();
      const monitor = createInstantBargeIn(onBargeIn);

      monitor.start(mockStream);
      expect(monitor.active).toBe(true);

      monitor.stop();
      expect(monitor.active).toBe(false);

      mockAnalyser.setLevel(BARGE_IN_RMS_THRESHOLD + 0.02);
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * BARGE_IN_SUSTAINED_FRAMES);

      expect(onBargeIn).not.toHaveBeenCalled();
    });

    it("fires only once per start", () => {
      const onBargeIn = vi.fn();
      const monitor = createInstantBargeIn(onBargeIn);

      monitor.start(mockStream);

      mockAnalyser.setLevel(BARGE_IN_RMS_THRESHOLD + 0.02);
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * BARGE_IN_SUSTAINED_FRAMES);
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * BARGE_IN_SUSTAINED_FRAMES);

      expect(onBargeIn).toHaveBeenCalledTimes(1);
    });

    it("can fire again after restart", () => {
      const onBargeIn = vi.fn();
      const monitor = createInstantBargeIn(onBargeIn);

      monitor.start(mockStream);
      mockAnalyser.setLevel(BARGE_IN_RMS_THRESHOLD + 0.02);
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * BARGE_IN_SUSTAINED_FRAMES);
      expect(onBargeIn).toHaveBeenCalledTimes(1);

      monitor.start(mockStream);
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * BARGE_IN_SUSTAINED_FRAMES);
      expect(onBargeIn).toHaveBeenCalledTimes(2);
    });

    it("respects custom threshold", () => {
      const onBargeIn = vi.fn();
      const customThreshold = 0.1;
      const monitor = createInstantBargeIn(onBargeIn, { threshold: customThreshold });

      monitor.start(mockStream);

      mockAnalyser.setLevel(customThreshold - 0.02);
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * BARGE_IN_SUSTAINED_FRAMES);
      expect(onBargeIn).not.toHaveBeenCalled();

      mockAnalyser.setLevel(customThreshold + 0.02);
      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * BARGE_IN_SUSTAINED_FRAMES);
      expect(onBargeIn).toHaveBeenCalledTimes(1);
    });

    it("respects custom sustained frames", () => {
      const onBargeIn = vi.fn();
      const customFrames = 4;
      const monitor = createInstantBargeIn(onBargeIn, { sustainedFrames: customFrames });

      monitor.start(mockStream);
      mockAnalyser.setLevel(BARGE_IN_RMS_THRESHOLD + 0.02);

      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS * (customFrames - 1));
      expect(onBargeIn).not.toHaveBeenCalled();

      vi.advanceTimersByTime(BARGE_IN_SAMPLE_INTERVAL_MS);
      expect(onBargeIn).toHaveBeenCalledTimes(1);
    });

    it("returns false when AudioContext is unavailable", () => {
      vi.stubGlobal("AudioContext", undefined);

      const onBargeIn = vi.fn();
      const monitor = createInstantBargeIn(onBargeIn);

      expect(monitor.start(mockStream)).toBe(false);
      expect(monitor.active).toBe(false);
    });
  });
});
