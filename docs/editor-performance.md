# Editor typing performance baseline

Run a short-note ASCII typing benchmark in Playwright's mobile-emulated Chromium:

```sh
pnpm e2e e2e/editor-performance.spec.ts
```

The test uses a 390×844 viewport, 4× CPU throttling, and 90 ASCII
characters at a 50ms interval. It reports results under
`EDITOR_TYPING_BASELINE` and attaches `editor-typing-baseline.json` to
the Playwright result. No timing threshold is enforced in CI.

To repeat the benchmark on the same machine:

```sh
pnpm e2e e2e/editor-performance.spec.ts --repeat-each=10
```

To collect a sampled V8 CPU profile for JavaScript hotspot diagnosis:

```sh
FLOE_EDITOR_CPU_PROFILE=1 pnpm e2e e2e/editor-performance.spec.ts
```

The optional `editor-typing.cpuprofile` attachment can be opened in
Chrome DevTools. Profiling adds overhead, so **do not compare profiled runs
against unprofiled runs** as timing benchmarks.

## React refresh A/B

The same test file runs five isolated scenarios: `baseline-before`,
`skip-navigation`, `skip-app`, `skip-both`, and `baseline-after`.
The two baselines bracket the experiments to expose environmental drift.
The diagnostic flags only suppress the two document-subscription
`setState` calls; editor, Loro, search, and persistence still execute.

These switches intentionally leave React views stale during an experiment
and **must not be used as a production optimization**. Compare both the
`react.*` counts and the keyboard latency proxies. A reduced render count
without a lower input-delay metric does not prove the renders caused typing
lag. Re-run on a production build and a physical Android device before
drawing conclusions about end-user latency.

## What the output means

- `keydownToNextAnimationFrameMs`: keydown to the next animation-frame
  callback, **not the time until a character appears on screen**.
- `stages.editor.keydownToStateUpdate`: keydown to CodeMirror's
  `docChanged` callback (not the final painted frame).
- `stages.editor.docChanged`, `stages.loro.*`: update notification counts.
  These are not a measurement of all internal CodeMirror or Loro CPU work.
- `stages.search.*`: search index update and synchronization time.
- `stages.react.*`: React Profiler `actualDuration`. `react.App`
  includes descendants and overlaps `react.NoteWorkspace`; **do not add
  these numbers together**.
- `stages.storage.saveRequested`: persistence requests from document
  subscriptions, before the queue.
- `stages.storage.exportSnapshot`: synchronous snapshot export time.
- `stages.storage.encrypt`: elapsed encryption promise duration.
- `stages.storage.indexedDbPut`: elapsed IndexedDB write promise duration.
- `stages.storage.saveCompleted`: successful document save count.
- `longTasks`: tasks of roughly 50ms or more on the main thread.
  Shorter blocking tasks are not included.

`totalMs` for asynchronous stages is **wall-clock time**, including
waiting; it is not equivalent to main-thread CPU time. The
`keydownToStateUpdate` count should be compared to the number of typed
characters to catch unexpected non-typing changes.

The recorder is present only in the benchmark page (installed before
the app loads), and records stage names and numeric durations, not
document content. The app's normal execution path does not enable the
recorder or React Profilers.

## Interpreting results

Run the benchmark repeatedly using the same browser, machine, CPU
throttling, and build. Compare p50/p95 and the stage counts between the
baseline commit and an optimization. CPU profiling is for identifying
which JavaScript functions occupy main-thread time.

Mobile emulation and synthetic Playwright keystrokes do **not** reproduce
Android hardware, keyboard, or actual screen paint. Verify any perceived
typing improvement on a physical Android device separately.
