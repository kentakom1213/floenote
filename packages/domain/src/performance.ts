// Opt-in diagnostic hook. Normal application sessions do not install a recorder.
type EditorPerformanceRecorder = {
  record: (name: string, durationMs: number) => void;
  // Experimental A/B switches; never enabled in normal app sessions.
  suppressAppRefresh?: boolean;
  suppressNavigationRefresh?: boolean;
};

function recorder(): EditorPerformanceRecorder | undefined {
  return (globalThis as typeof globalThis & {
    __floeEditorPerformance?: EditorPerformanceRecorder;
  }).__floeEditorPerformance;
}

function now(): number {
  const browserPerformance = (globalThis as typeof globalThis & {
    performance?: { now: () => number };
  }).performance;
  return browserPerformance?.now() ?? Date.now();
}

export function isEditorPerformanceEnabled(): boolean {
  return recorder() !== undefined;
}

export function shouldSuppressEditorRefresh(
  kind: "app" | "navigation",
): boolean {
  const active = recorder();
  return kind === "app"
    ? active?.suppressAppRefresh === true
    : active?.suppressNavigationRefresh === true;
}

export function recordEditorPerformance(name: string, durationMs = 0): void {
  recorder()?.record(name, durationMs);
}

export function measureEditorPerformance<T>(name: string, action: () => T): T {
  const active = recorder();
  if (!active) return action();
  const start = now();
  try {
    return action();
  } finally {
    active.record(name, now() - start);
  }
}

export async function measureEditorPerformanceAsync<T>(
  name: string,
  action: () => Promise<T>,
): Promise<T> {
  const active = recorder();
  if (!active) return action();
  const start = now();
  try {
    return await action();
  } finally {
    active.record(name, now() - start);
  }
}
