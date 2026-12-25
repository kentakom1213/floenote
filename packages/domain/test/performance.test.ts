import { afterEach, expect, it } from "vitest";

import {
  isEditorPerformanceEnabled,
  measureEditorPerformance,
  measureEditorPerformanceAsync,
  recordEditorPerformance,
  shouldSuppressEditorRefresh,
} from "../src/performance.js";

type Recorder = { record: (name: string, durationMs: number) => void };
const target = globalThis as typeof globalThis & {
  __floeEditorPerformance?: Recorder;
};

afterEach(() => {
  delete target.__floeEditorPerformance;
});

it("leaves application actions unchanged when no recorder is installed", async () => {
  expect(isEditorPerformanceEnabled()).toBe(false);
  expect(measureEditorPerformance("sync", () => 42)).toBe(42);
  await expect(
    measureEditorPerformanceAsync("async", async () => "ok"),
  ).resolves.toBe("ok");
  recordEditorPerformance("event");
});

it("records named durations and event counts when enabled", async () => {
  const samples: Array<{ name: string; durationMs: number }> = [];
  target.__floeEditorPerformance = {
    record: (name, durationMs) => samples.push({ name, durationMs }),
  };

  expect(isEditorPerformanceEnabled()).toBe(true);
  expect(measureEditorPerformance("sync", () => 42)).toBe(42);
  await measureEditorPerformanceAsync("async", async () => 42);
  recordEditorPerformance("event");

  expect(samples.map((sample) => sample.name)).toEqual([
    "sync",
    "async",
    "event",
  ]);
  expect(samples[0]?.durationMs).toBeGreaterThanOrEqual(0);
  expect(samples[1]?.durationMs).toBeGreaterThanOrEqual(0);
  expect(samples[2]?.durationMs).toBe(0);
});

it("keeps experimental refresh suppression off without explicit flags", () => {
  expect(shouldSuppressEditorRefresh("app")).toBe(false);
  expect(shouldSuppressEditorRefresh("navigation")).toBe(false);

  target.__floeEditorPerformance = {
    record() {},
    suppressAppRefresh: true,
  };
  expect(shouldSuppressEditorRefresh("app")).toBe(true);
  expect(shouldSuppressEditorRefresh("navigation")).toBe(false);
});

