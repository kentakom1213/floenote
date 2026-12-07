import "fake-indexeddb/auto";

import { mkdirSync, writeFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { NoteDocument, NoteProject } from "@floe-note/document";
import { expect, it } from "vitest";
import {
  decryptWorkspaceStoragePayload,
  encryptWorkspaceStoragePayload,
} from "../../crypto/src/workspace-storage-crypto.js";
import { WorkspaceSyncEngine } from "../../sync/src/index.js";
import type { Transport } from "../../transport/src/transport.js";
import { DexieWorkspaceStorage } from "../src/dexie-workspace-storage.js";
import type { WorkspaceStorageCrypto } from "../src/workspace-storage.js";

const BODY_BYTES = 5_000;
const KEY_EPOCH = 1;
// Synthetic, benchmark-only key. Never use it for user data.
const WORKSPACE_KEY = new Uint8Array(32).fill(42);

type Traffic = { messages: number; bytes: number };

// Deliver in FIFO order, yielding between messages so persistence can progress.
// Both engines subscribe before any messages are delivered.
class QueuedTransport implements Transport {
  peer!: QueuedTransport;
  readonly handlers = new Set<(data: Uint8Array) => void>();
  readonly traffic: Traffic = { messages: 0, bytes: 0 };
  closed = false;

  constructor(private readonly queue: (() => void)[]) {}

  send(data: Uint8Array): void {
    if (this.closed) return;
    const copy = data.slice();
    this.traffic.messages += 1;
    this.traffic.bytes += copy.byteLength;
    this.queue.push(() => {
      if (!this.peer.closed) {
        for (const handler of this.peer.handlers) handler(copy);
      }
    });
  }

  onMessage(handler: (data: Uint8Array) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  close(): void {
    this.closed = true;
    this.handlers.clear();
  }
}

function createFixture(count: number): NoteProject {
  const project = NoteProject.create();
  let seed = 0x12345678;
  const alphabet = "abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  for (let index = 0; index < count; index += 1) {
    let body = "";
    for (let offset = 0; offset < BODY_BYTES; offset += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      body += offset % 80 === 79 ? "\n" : alphabet[seed % alphabet.length];
    }
    project.createDocumentWithInitialState({
      title: `Benchmark note ${index + 1}`,
      body,
      createdAt: 1,
      updatedAt: 1,
      tags: [],
    });
  }
  return project;
}

function counters() {
  return {
    documentSnapshots: 0,
    manifestSnapshots: 0,
    documentEncryptions: 0,
    manifestEncryptions: 0,
    documentWriteRequests: 0,
    manifestWriteRequests: 0,
  };
}

async function measure(documents: number, trial: number) {
  const source = createFixture(documents);
  const storage = new DexieWorkspaceStorage();
  const counts = counters();
  const crypto: WorkspaceStorageCrypto = {
    async encryptWorkspaceStoragePayload(id, epoch, context, plaintext) {
      if (context.kind === "document") counts.documentEncryptions += 1;
      if (context.kind === "manifest") counts.manifestEncryptions += 1;
      return encryptWorkspaceStoragePayload(id, epoch, context, WORKSPACE_KEY, plaintext);
    },
    async decryptWorkspaceStoragePayload(id, context, envelope) {
      return {
        keyEpoch: KEY_EPOCH,
        plaintext: await decryptWorkspaceStoragePayload(
          id, KEY_EPOCH, context, WORKSPACE_KEY, envelope,
        ),
      };
    },
  };
  const queue: (() => void)[] = [];
  const left = new QueuedTransport(queue);
  const right = new QueuedTransport(queue);
  left.peer = right;
  right.peer = left;
  const errors: unknown[] = [];
  let start = 0;
  let firstRemoteStateMs: number | undefined;
  let stopWatching: (() => void) | undefined;
  const engines: WorkspaceSyncEngine[] = [];

  const exportDocument = NoteDocument.prototype.exportSnapshot;
  const exportManifest = NoteProject.prototype.exportManifestSnapshot;
  const put = IDBObjectStore.prototype.put;
  const add = IDBObjectStore.prototype.add;
  const countWrite = (store: IDBObjectStore) => {
    if (store.name === "documents") counts.documentWriteRequests += 1;
    if (store.name === "manifests") counts.manifestWriteRequests += 1;
  };

  try {
    const target = await storage.initializeJoinedWorkspace(source.id, crypto, KEY_EPOCH);
    stopWatching = storage.watchWorkspace(target, crypto, KEY_EPOCH);
    await storage.flushPendingWrites();
    Object.assign(counts, counters());

    // Count calls without retaining exported buffers (important for large cases).
    NoteDocument.prototype.exportSnapshot = function () {
      counts.documentSnapshots += 1;
      return exportDocument.call(this);
    };
    NoteProject.prototype.exportManifestSnapshot = function () {
      counts.manifestSnapshots += 1;
      return exportManifest.call(this);
    };
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      countWrite(this);
      return put.apply(this, args);
    };
    IDBObjectStore.prototype.add = function (...args: Parameters<typeof add>) {
      countWrite(this);
      return add.apply(this, args);
    };

    const debugLogger = (event: { event: string; details: Record<string, unknown> }) => {
      if (event.event === "message.error") errors.push(event.details);
    };
    engines.push(
      new WorkspaceSyncEngine(source, left, {
        debugLogger,
        onInitialSyncError: (error) => errors.push(error),
        onRemoteDocumentVersionConfirmed: () => {},
      }),
      new WorkspaceSyncEngine(target, right, {
        debugLogger,
        onInitialSyncError: (error) => errors.push(error),
        onInitialRemoteStateReceived: () => {
          firstRemoteStateMs = performance.now() - start;
        },
        onRemoteDocumentVersionConfirmed: () => {},
      }),
    );

    start = performance.now();
    for (const engine of engines) engine.start();
    for (let index = 0; index < queue.length; index += 1) {
      if (index >= 100_000) throw new Error("Unexpected sync message loop");
      queue[index]!();
      await setImmediate();
    }
    const deliveryMs = performance.now() - start;
    await storage.flushPendingWrites();
    const persistedMs = performance.now() - start;

    // Capture the timed region before marking bootstrap ready or reopening.
    const sample = {
      documents,
      bodyBytes: documents * BODY_BYTES,
      trial,
      firstRemoteStateMs,
      deliveryMs,
      persistenceTailMs: persistedMs - deliveryMs,
      persistedMs,
      ...counts,
      sourceToTarget: { ...left.traffic },
      targetToSource: { ...right.traffic },
    };

    expect(errors).toEqual([]);
    expect(firstRemoteStateMs).toBeDefined();
    expect(target.getAllDocuments()).toHaveLength(documents);
    await storage.completeJoinedWorkspaceBootstrap(source.id);
    stopWatching();
    stopWatching = undefined;
    const reopened = (await storage.openWorkspace(source.id, crypto)).project;
    expect(reopened.getAllDocuments()).toHaveLength(documents);
    for (const note of source.getAllDocuments()) {
      const actual = reopened.getDocument(note.id);
      expect(actual?.title).toBe(note.title);
      expect(actual?.bodyText).toBe(note.bodyText);
    }
    return sample;
  } finally {
    for (const engine of engines) engine.stop();
    stopWatching?.();
    NoteDocument.prototype.exportSnapshot = exportDocument;
    NoteProject.prototype.exportManifestSnapshot = exportManifest;
    IDBObjectStore.prototype.put = put;
    IDBObjectStore.prototype.add = add;
    await storage.eraseAllLocalData();
  }
}

type Sample = Awaited<ReturnType<typeof measure>>;
const samples: Sample[] = [];

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function report(): void {
  const directory = "benchmark-results";
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    `${directory}/initial-sync.json`,
    JSON.stringify({ schemaVersion: 1, environment: "node/fake-indexeddb/queued-memory", samples }, null, 2) + "\n",
  );
  const lines = [
    "## Initial sync benchmark",
    "",
    "Median of completed trials; timings in ms, sizes in bytes.",
    "Real Loro and storage encryption; simulated transport and IndexedDB.",
    "",
    "| Documents | Trials | First state | All messages | Persistence tail | Total | Document snapshots | Document encryptions | Document write requests | Manifest writes | Messages (out / back) | Bytes (out / back) |",
    "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const documents of [...new Set(samples.map((sample) => sample.documents))]) {
    const group = samples.filter((sample) => sample.documents === documents);
    const m = (get: (sample: Sample) => number) => median(group.map(get)).toFixed(0);
    lines.push(
      `| ${documents} | ${group.length} | ${m(s => s.firstRemoteStateMs!)} | ${m(s => s.deliveryMs)} | ${m(s => s.persistenceTailMs)} | ${m(s => s.persistedMs)} | ${m(s => s.documentSnapshots)} | ${m(s => s.documentEncryptions)} | ${m(s => s.documentWriteRequests)} | ${m(s => s.manifestWriteRequests)} | ${m(s => s.sourceToTarget.messages)} / ${m(s => s.targetToSource.messages)} | ${m(s => s.sourceToTarget.bytes)} / ${m(s => s.targetToSource.bytes)} |`,
    );
  }
  writeFileSync(`${directory}/summary.md`, lines.join("\n") + "\n");
}

const cases = [
  { documents: 20, trials: 3 },
  { documents: 200, trials: 3 },
];
if (process.env.FLOE_BENCHMARK_LARGE === "true") {
  cases.push({ documents: 1_000, trials: 1 });
}

for (const { documents, trials } of cases) {
  for (let trial = 1; trial <= trials; trial += 1) {
    it(`initial sync: ${documents} documents, trial ${trial}`, async () => {
      const sample = await measure(documents, trial);
      samples.push(sample);
      report();
      console.log(JSON.stringify(sample));
    });
  }
}
