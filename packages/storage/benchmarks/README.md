# Initial sync benchmark

From the repository root:

```sh
pnpm exec vitest run --config vitest.benchmark.config.ts
FLOE_BENCHMARK_LARGE=true pnpm exec vitest run --config vitest.benchmark.config.ts
```

The separate GitHub Actions workflow runs 20 and 200 documents three times each;
the 1,000-document case is opt-in (one trial) because the baseline may perform
quadratically many writes. Each document has 5,000 bytes of deterministic
synthetic ASCII body text and a fresh initial CRDT history. IDs and nonces vary.
No user data or keys are used. Compare medians and operation counts on the same
runner class; there are no timing assertions.

Both sync engines run with a queued in-memory transport. Only the empty joining
Workspace uses storage, with real Loro, production storage encryption, and
Dexie backed by fake-indexeddb. Message counts and byte counts are plaintext
protocol traffic (including acknowledgements), not encrypted WebRTC wire
traffic. Replication observation persistence, UI, device pairing, signaling,
network latency, sync transport encryption, and browser disk I/O are excluded.

Fixture creation, empty Workspace initialization and its first save are excluded
from the timed region. First-state time marks the first full-state completion
callback, while delivery time includes all queued messages, including duplicates.
Persistence tail measures the final wait for pending writes after delivery;
total includes overlapping persistence and delivery. Snapshot and encryption
calls and IndexedDB document/manifest put/add requests are counted, not physical
disk writes or committed transactions. A reopen and content comparison validate
that every document was persisted, outside the timed region.

Results: `benchmark-results/initial-sync.json` (individual trials) and
`benchmark-results/summary.md` (medians). The workflow publishes both as an
artifact, and the latter as a job summary. A failed trial fails the workflow;
completed samples remain available.
