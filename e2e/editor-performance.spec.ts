import { expect, test } from "./fixtures.js";
import { createSecuredProject } from "./project.js";

type TypingSamples = {
  keydownToNextFrameMs: number[];
  inputEventCount: number;
  longTaskDurationsMs: number[];
  activities: Record<string, number[]>;
};

type RecorderWindow = Window & {
  __floeTypingBaseline?: { stop: () => TypingSamples };
  __floeEditorPerformance?: {
    record: (name: string, durationMs: number) => void;
    registerKeydown: (startMs: number) => void;
    reset: () => void;
    read: () => Record<string, number[]>;
    suppressAppRefresh: boolean;
    suppressNavigationRefresh: boolean;
  };
};

const TEXT = "the quick brown fox jumps over the lazy dog. ".repeat(2);
const CPU_THROTTLING_RATE = 4;
const KEYSTROKE_DELAY_MS = 50;

// A/B controls affect only document-change-driven React refresh notifications.
// Other updates, search indexing, persistence, and CRDT commits stay enabled.
const variants = [
  { name: "baseline-before", suppressAppRefresh: false, suppressNavigationRefresh: false },
  { name: "skip-navigation", suppressAppRefresh: false, suppressNavigationRefresh: true },
  { name: "skip-app", suppressAppRefresh: true, suppressNavigationRefresh: false },
  { name: "skip-both", suppressAppRefresh: true, suppressNavigationRefresh: true },
  { name: "baseline-after", suppressAppRefresh: false, suppressNavigationRefresh: false },
] as const;

test.use({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  hasTouch: true,
  isMobile: true,
});

function percentile(values: readonly number[], percentileRank: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.max(0, Math.ceil((percentileRank / 100) * sorted.length) - 1);
  return Number((sorted[index] ?? 0).toFixed(2));
}

for (const variant of variants) {
test(`records typing performance: ${variant.name}`, async ({
  page,
  prfAuthenticator,
}) => {
  // Set up the recorder before React mounts. It is absent in normal app sessions.
  await page.addInitScript(({ suppressAppRefresh, suppressNavigationRefresh }) => {
    const activities: Record<string, number[]> = {};
    const pendingKeydowns: number[] = [];
    const metrics = window as RecorderWindow;
    metrics.__floeEditorPerformance = {
      suppressAppRefresh,
      suppressNavigationRefresh,
      record(name, durationMs) {
        (activities[name] ??= []).push(durationMs);
        if (name === "editor.docChanged") {
          const startedAt = pendingKeydowns.shift();
          if (startedAt !== undefined) {
            (activities["editor.keydownToStateUpdate"] ??= []).push(
              performance.now() - startedAt,
            );
          }
        }
      },
      registerKeydown(startedAt) {
        pendingKeydowns.push(startedAt);
      },
      reset() {
        pendingKeydowns.length = 0;
        for (const key of Object.keys(activities)) delete activities[key];
      },
      read() {
        return Object.fromEntries(
          Object.entries(activities).map(([key, values]) => [key, [...values]]),
        );
      },
    };
  }, variant);

  await createSecuredProject(page);

  const editor = page.locator('.editor [contenteditable="true"]');
  await expect(editor).toBeVisible();

  // Separate startup and first-edit work from the measured typing burst.
  await editor.fill("warmup");
  await editor.fill("");
  await editor.click();
  await page.waitForTimeout(250);

  await page.evaluate(() => {
    const content = document.querySelector<HTMLElement>(
      '.editor [contenteditable="true"]',
    );
    if (!content) throw new Error("Editor content was not found");

    const metrics = (window as RecorderWindow).__floeEditorPerformance;
    if (!metrics) throw new Error("Performance recorder was not installed");
    metrics.reset();

    const keydownToNextFrameMs: number[] = [];
    const longTaskDurationsMs: number[] = [];
    let inputEventCount = 0;

    const handleKeydown = (event: KeyboardEvent) => {
      if (
        event.key.length !== 1 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing
      ) {
        return;
      }

      const startedAt = performance.now();
      metrics.registerKeydown(startedAt);
      requestAnimationFrame(() => {
        // This measures the first animation-frame callback after keydown,
        // NOT the actual time the character becomes visible on screen.
        keydownToNextFrameMs.push(performance.now() - startedAt);
      });
    };
    const handleInput = () => {
      inputEventCount += 1;
    };

    content.addEventListener("keydown", handleKeydown, true);
    content.addEventListener("input", handleInput, true);

    const observer = PerformanceObserver.supportedEntryTypes.includes("longtask")
      ? new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longTaskDurationsMs.push(entry.duration);
          }
        })
      : null;
    observer?.observe({ entryTypes: ["longtask"] });

    (window as RecorderWindow).__floeTypingBaseline = {
      stop: () => {
        content.removeEventListener("keydown", handleKeydown, true);
        content.removeEventListener("input", handleInput, true);
        observer?.disconnect();
        return {
          keydownToNextFrameMs,
          inputEventCount,
          longTaskDurationsMs,
          activities: metrics.read(),
        };
      },
    };
  });

  // Mobile layout + CPU slowdown is repeatable on desktop Chromium, but does
  // not reproduce Android hardware, OS keyboard or its real paint latency.
  const cdp = prfAuthenticator;
  const cpuProfileEnabled = process.env.FLOE_EDITOR_CPU_PROFILE === "1";
  let cpuProfileRunning = false;
  try {
    await cdp.send("Emulation.setCPUThrottlingRate", {
      rate: CPU_THROTTLING_RATE,
    });
    if (cpuProfileEnabled) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.start");
      cpuProfileRunning = true;
    }

    await page.keyboard.type(TEXT, { delay: KEYSTROKE_DELAY_MS });
    await expect(editor).toContainText(TEXT);
    if (cpuProfileRunning) {
      const { profile } = await cdp.send("Profiler.stop");
      cpuProfileRunning = false;
      await test.info().attach("editor-typing.cpuprofile", {
        body: JSON.stringify(profile),
        contentType: "application/json",
      });
    }
    // Let the final animation frame and PerformanceObserver callbacks run.
    await page.waitForTimeout(250);

    const samples = await page.evaluate(() => {
      const target = window as RecorderWindow;
      const recorder = target.__floeTypingBaseline;
      if (!recorder) throw new Error("Typing recorder was not installed");
      delete target.__floeTypingBaseline;
      return recorder.stop();
    });

    expect(samples.keydownToNextFrameMs).toHaveLength(TEXT.length);
    expect(samples.activities["editor.docChanged"]?.length).toBeGreaterThan(0);
    expect(samples.activities["loro.userEditUpdate"]?.length).toBeGreaterThan(0);

    const stageTimings = Object.fromEntries(
      Object.entries(samples.activities)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([stage, durations]) => [
          stage,
          {
            count: durations.length,
            totalMs: Number(
              durations.reduce((sum, duration) => sum + duration, 0).toFixed(2),
            ),
            p50Ms: percentile(durations, 50),
            p95Ms: percentile(durations, 95),
          },
        ]),
    );

    const report = {
      scenario: "short-note-ascii-typing",
      variant: variant.name,
      suppressAppRefresh: variant.suppressAppRefresh,
      suppressNavigationRefresh: variant.suppressNavigationRefresh,
      environment: "mobile-emulated Chromium (not a physical Android device)",
      viewport: { width: 390, height: 844, deviceScaleFactor: 3 },
      cpuThrottlingRate: CPU_THROTTLING_RATE,
      typedCharacters: TEXT.length,
      keystrokeDelayMs: KEYSTROKE_DELAY_MS,
      cpuProfileEnabled,
      stages: stageTimings,
      keydownToNextAnimationFrameMs: {
        p50: percentile(samples.keydownToNextFrameMs, 50),
        p95: percentile(samples.keydownToNextFrameMs, 95),
        max: percentile(samples.keydownToNextFrameMs, 100),
        count: samples.keydownToNextFrameMs.length,
      },
      inputEventCount: samples.inputEventCount,
      longTasks: {
        count: samples.longTaskDurationsMs.length,
        totalDurationMs: Number(
          samples.longTaskDurationsMs.reduce((total, ms) => total + ms, 0).toFixed(2),
        ),
      },
    };

    console.log(`EDITOR_TYPING_BASELINE ${JSON.stringify(report)}`);
    await test.info().attach("editor-typing-baseline.json", {
      body: JSON.stringify(report, null, 2),
      contentType: "application/json",
    });
  } finally {
    if (cpuProfileRunning) {
      await cdp.send("Profiler.stop");
    }
    if (cpuProfileEnabled) {
      await cdp.send("Profiler.disable");
    }
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  }
});
}

