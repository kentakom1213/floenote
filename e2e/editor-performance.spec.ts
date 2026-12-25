import { expect, test } from "./fixtures.js";
import { createSecuredProject } from "./project.js";

type TypingSamples = {
  keydownToNextFrameMs: number[];
  inputEventCount: number;
  longTaskDurationsMs: number[];
};

type RecorderWindow = Window & {
  __floeTypingBaseline?: { stop: () => TypingSamples };
};

const TEXT = "the quick brown fox jumps over the lazy dog. ".repeat(2);
const CPU_THROTTLING_RATE = 4;
const KEYSTROKE_DELAY_MS = 50;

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

test("records an editor typing baseline without enforcing timing thresholds", async ({
  page,
}) => {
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
        };
      },
    };
  });

  // Mobile layout + CPU slowdown is repeatable on desktop Chromium, but does
  // not reproduce Android hardware, OS keyboard or its real paint latency.
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setCPUThrottlingRate", {
      rate: CPU_THROTTLING_RATE,
    });

    await page.keyboard.type(TEXT, { delay: KEYSTROKE_DELAY_MS });
    await expect(editor).toContainText(TEXT);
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

    const report = {
      scenario: "short-note-ascii-typing",
      environment: "mobile-emulated Chromium (not a physical Android device)",
      viewport: { width: 390, height: 844, deviceScaleFactor: 3 },
      cpuThrottlingRate: CPU_THROTTLING_RATE,
      typedCharacters: TEXT.length,
      keystrokeDelayMs: KEYSTROKE_DELAY_MS,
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
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.detach();
  }
});
