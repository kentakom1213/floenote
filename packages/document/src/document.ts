import { measureEditorPerformance, recordEditorPerformance, type DocumentId } from "@floe-note/domain";
import {
  decodeFrontiers,
  encodeFrontiers,
  LoroDoc,
  LoroList,
  type LoroText,
} from "loro-crdt";

const EDITOR_UNDO_EXCLUDE_ORIGIN_PREFIX = "floe:non-editor:";

export type BodyRangeMutation = {
  from: number;
  to: number;
  insert: string;
  expected: string;
};

export type DocumentEditorBinding = {
  doc: LoroDoc;
  getText: (doc: LoroDoc) => LoroText;
  undoExcludeOriginPrefixes: readonly string[];
  beginEditorHistoryGroup: () => void;
  endEditorHistoryGroup: () => void;
  flushEditorHistoryBoundary: () => void;
  registerExternalBodyMutationHandler: (
    handler: (mutation: BodyRangeMutation) => boolean,
  ) => () => void;
};

export type TaskMarkerToggle = {
  sourceStart: number;
  sourceEnd: number;
  lineStart: number;
  lineEnd: number;
  sourceLine: string;
  sourceMarker: "[ ]" | "[x]" | "[X]";
  checked: boolean;
};

export type NoteDocumentInitialState = {
  title: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  tags: readonly string[];
};

export class NoteDocument {
  readonly id: DocumentId;
  readonly #doc: LoroDoc;
  #suppressAutomaticTimestamp = false;
  #automaticTimestampPending = false;
  #automaticTimestampScheduleId = 0;
  #automaticTimestampDeferDepth = 0;
  #automaticTimestampDirty = false;
  #externalBodyMutationHandler:
    | ((mutation: BodyRangeMutation) => boolean)
    | null = null;

  private constructor(id: DocumentId, doc: LoroDoc) {
    this.id = id;
    this.#doc = doc;

    this.#doc.subscribeLocalUpdates(() => {
      recordEditorPerformance(
        this.#suppressAutomaticTimestamp ? "loro.nonEditorUpdate" : "loro.userEditUpdate",
      );
      if (this.#suppressAutomaticTimestamp) return;

      if (this.#automaticTimestampDeferDepth > 0) {
        this.#automaticTimestampDirty = true;
        return;
      }

      this.#scheduleAutomaticTimestamp();
    });
  }

  static create(id: DocumentId, title: string, now = Date.now()): NoteDocument {
    const doc = new LoroDoc();
    const meta = doc.getMap("meta");

    meta.set("title", title);
    meta.set("createdAt", now);
    meta.set("updatedAt", now);
    meta.ensureMergeableList("tags");
    doc.getText("body");
    doc.commit();

    return new NoteDocument(id, doc);
  }

  static createWithInitialState(
    id: DocumentId,
    initial: NoteDocumentInitialState,
  ): NoteDocument {
    assertInitialTimestamp(initial.createdAt, "createdAt");
    assertInitialTimestamp(initial.updatedAt, "updatedAt");

    const doc = new LoroDoc();
    const meta = doc.getMap("meta");
    meta.set("title", initial.title);
    meta.set("createdAt", initial.createdAt);
    meta.set("updatedAt", initial.updatedAt);

    const tags = meta.ensureMergeableList("tags");
    initial.tags.forEach((tag, index) => {
      tags.insert(index, tag);
    });

    const body = doc.getText("body");
    if (initial.body.length > 0) {
      body.insert(0, initial.body);
    }
    doc.commit();

    return new NoteDocument(id, doc);
  }

  static empty(id: DocumentId): NoteDocument {
    return new NoteDocument(id, new LoroDoc());
  }

  static fromSnapshot(id: DocumentId, snapshot: Uint8Array): NoteDocument {
    return new NoteDocument(id, LoroDoc.fromSnapshot(snapshot));
  }

  get title(): string {
    const value = this.#doc.getMap("meta").get("title");
    return typeof value === "string" ? value : "";
  }

  get createdAt(): number | null {
    return this.#getTimestamp("createdAt");
  }

  get updatedAt(): number | null {
    return this.#getTimestamp("updatedAt");
  }

  get tags(): readonly string[] {
    return normalizeStoredTags(this.#getTagsList()?.toArray() ?? []);
  }

  setTitle(title: string): void {
    if (title === this.title) return;

    this.#commitLocalMutation(() => {
      this.#doc.getMap("meta").set("title", title);
    });
  }

  setTags(tags: readonly string[]): void {
    const normalized = normalizeTags(tags);
    if (sameStrings(normalized, this.tags)) return;

    this.#commitLocalMutation(() => {
      const list = this.#ensureTagsList();
      if (list.length > 0) list.delete(0, list.length);

      normalized.forEach((tag, index) => {
        list.insert(index, tag);
      });
    });
  }

  addTag(tag: string): void {
    const normalized = normalizeTag(tag);
    if (this.tags.includes(normalized)) return;

    this.#commitLocalMutation(() => {
      const list = this.#ensureTagsList();
      list.insert(list.length, normalized);
    });
  }

  removeTag(tag: string): void {
    const normalized = normalizeTag(tag);
    const list = this.#getTagsList();
    if (!list) return;

    const values = list.toArray();
    const indexes = values.flatMap((value, index) =>
      typeof value === "string" && value.trim() === normalized ? [index] : [],
    );
    if (indexes.length === 0) return;

    this.#commitLocalMutation(() => {
      for (const index of indexes.reverse()) {
        list.delete(index, 1);
      }
    });
  }

  get bodyText(): string {
    return this.#doc.getText("body").toString();
  }

  captureHistoryFrontiers(): Uint8Array {
    return encodeFrontiers(this.#doc.frontiers());
  }

  matchesHistoryFrontiers(encodedFrontiers: Uint8Array): boolean {
    try {
      const frontiers = decodeFrontiers(encodedFrontiers);
      return this.#doc.cmpFrontiers(this.#doc.frontiers(), frontiers) === 0;
    } catch {
      return false;
    }
  }

  createHistoricalView(encodedFrontiers: Uint8Array): NoteDocument | null {
    try {
      const historicalDoc = this.#doc.forkAt(
        decodeFrontiers(encodedFrontiers),
      );
      historicalDoc.detach();
      return new NoteDocument(this.id, historicalDoc);
    } catch {
      return null;
    }
  }

  restoreFromHistoryFrontiers(encodedFrontiers: Uint8Array): boolean {
    const historical = this.createHistoricalView(encodedFrontiers);
    if (!historical) return false;

    const nextTitle = historical.title;
    const nextTags = [...historical.tags];
    const nextBody = historical.bodyText;

    if (
      nextTitle === this.title &&
      sameStrings(nextTags, this.tags) &&
      nextBody === this.bodyText
    ) {
      return false;
    }

    this.#withAutomaticTimestampSuppressed(() => {
      const meta = this.#doc.getMap("meta");
      meta.set("title", nextTitle);

      const tags = this.#ensureTagsList();
      if (tags.length > 0) tags.delete(0, tags.length);
      nextTags.forEach((tag, index) => {
        tags.insert(index, tag);
      });

      this.#doc.getText("body").update(nextBody);

      meta.set("updatedAt", Date.now());
      this.#doc.commit({ origin: "floe:history-restore" });
    });

    return true;
  }

  toggleTaskMarker(toggle: TaskMarkerToggle): boolean {
    const {
      sourceStart,
      sourceEnd,
      lineStart,
      lineEnd,
      sourceLine,
      sourceMarker,
      checked,
    } = toggle;

    if (
      !Number.isSafeInteger(sourceStart) ||
      !Number.isSafeInteger(sourceEnd) ||
      !Number.isSafeInteger(lineStart) ||
      !Number.isSafeInteger(lineEnd) ||
      sourceStart < lineStart ||
      sourceEnd > lineEnd ||
      sourceEnd - sourceStart !== 3 ||
      lineStart < 0 ||
      lineEnd < lineStart
    ) {
      return false;
    }

    const body = this.bodyText;
    if (lineEnd > body.length) return false;
    if (body.slice(lineStart, lineEnd) !== sourceLine) return false;
    if (body.slice(sourceStart, sourceEnd) !== sourceMarker) return false;

    const stateOffset = sourceStart + 1;
    const currentState = body[stateOffset];
    if (currentState !== " " && currentState !== "x" && currentState !== "X") {
      return false;
    }

    const nextState = checked ? "x" : " ";
    if (currentState === nextState) return false;

    const mutation: BodyRangeMutation = {
      from: stateOffset,
      to: stateOffset + 1,
      insert: nextState,
      expected: currentState,
    };

    if (this.#externalBodyMutationHandler) {
      // In Split mode the mounted source editor owns the CodeMirror view.
      // Route the edit through it so CodeMirror updates immediately and the
      // existing loro-codemirror transaction path performs the Loro commit.
      const handled = this.#externalBodyMutationHandler(mutation);
      return handled && this.bodyText[stateOffset] === nextState;
    }

    // LoroText's JavaScript API uses UTF-16 code-unit positions, the same
    // indexing unit as JavaScript String offsets. This keeps source mappings
    // correct even when emoji or other surrogate pairs precede the task.
    const text = this.#doc.getText("body");
    text.splice(stateOffset, 1, nextState);
    this.#doc.commit();
    return true;
  }

  exportSnapshot(): Uint8Array {
    this.#doc.commit();
    return this.#doc.export({ mode: "snapshot" });
  }

  exportUpdate(): Uint8Array {
    this.#doc.commit();
    return this.#doc.export({ mode: "update" });
  }

  importUpdate(update: Uint8Array): void {
    this.#doc.import(update);
  }

  subscribe(listener: () => void): () => void {
    return this.#doc.subscribe(() => listener());
  }

  subscribeLocalUpdates(listener: (update: Uint8Array) => void): () => void {
    return this.#doc.subscribeLocalUpdates(listener);
  }

  subscribeLocalUserEdits(listener: () => void): () => void {
    return this.#doc.subscribe((event) => {
      if (event.by !== "local") return;
      if (
        event.origin ===
        `${EDITOR_UNDO_EXCLUDE_ORIGIN_PREFIX}updated-at`
      ) {
        return;
      }
      listener();
    });
  }

  getEditorBinding(): DocumentEditorBinding {
    return {
      doc: this.#doc,
      getText: (doc) => doc.getText("body"),
      undoExcludeOriginPrefixes: [EDITOR_UNDO_EXCLUDE_ORIGIN_PREFIX],
      beginEditorHistoryGroup: () => {
        this.#automaticTimestampDeferDepth += 1;
      },
      endEditorHistoryGroup: () => {
        if (this.#automaticTimestampDeferDepth === 0) return;
        this.#automaticTimestampDeferDepth -= 1;

        if (
          this.#automaticTimestampDeferDepth === 0 &&
          this.#automaticTimestampDirty
        ) {
          this.#automaticTimestampDirty = false;
          this.#scheduleAutomaticTimestamp();
        }
      },
      flushEditorHistoryBoundary: () => {
        this.#flushAutomaticTimestamp();
      },
      registerExternalBodyMutationHandler: (handler) => {
        this.#externalBodyMutationHandler = handler;
        return () => {
          if (this.#externalBodyMutationHandler === handler) {
            this.#externalBodyMutationHandler = null;
          }
        };
      },
    };
  }

  #scheduleAutomaticTimestamp(): void {
    if (this.#automaticTimestampPending) return;

    this.#automaticTimestampPending = true;
    const scheduleId = ++this.#automaticTimestampScheduleId;

    void Promise.resolve().then(() => {
      if (
        !this.#automaticTimestampPending ||
        scheduleId !== this.#automaticTimestampScheduleId
      ) {
        return;
      }

      this.#automaticTimestampPending = false;

      if (this.#automaticTimestampDeferDepth > 0) {
        this.#automaticTimestampDirty = true;
        return;
      }

      this.#commitAutomaticTimestamp();
    });
  }

  #flushAutomaticTimestamp(): void {
    if (this.#automaticTimestampDeferDepth > 0) return;
    if (!this.#automaticTimestampPending && !this.#automaticTimestampDirty) {
      return;
    }

    this.#automaticTimestampPending = false;
    this.#automaticTimestampDirty = false;
    this.#automaticTimestampScheduleId += 1;
    this.#commitAutomaticTimestamp();
  }

  #commitAutomaticTimestamp(): void {
    this.#withAutomaticTimestampSuppressed(() => {
      this.#doc.getMap("meta").set("updatedAt", Date.now());
      measureEditorPerformance("loro.updatedAtCommit", () =>
        this.#doc.commit({
          origin: `${EDITOR_UNDO_EXCLUDE_ORIGIN_PREFIX}updated-at`,
        }),
      );
    });
  }

  #getTimestamp(key: "createdAt" | "updatedAt"): number | null {
    const value = this.#doc.getMap("meta").get(key);
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  #getTagsList(): LoroList | null {
    const value = this.#doc.getMap("meta").get("tags");
    return value instanceof LoroList ? value : null;
  }

  #ensureTagsList(): LoroList {
    return this.#doc.getMap("meta").ensureMergeableList("tags");
  }

  #commitLocalMutation(mutate: () => void): void {
    this.#withAutomaticTimestampSuppressed(() => {
      mutate();
      this.#doc.getMap("meta").set("updatedAt", Date.now());
      this.#doc.commit({
        origin: `${EDITOR_UNDO_EXCLUDE_ORIGIN_PREFIX}metadata`,
      });
    });
  }

  #withAutomaticTimestampSuppressed<T>(run: () => T): T {
    const previous = this.#suppressAutomaticTimestamp;
    this.#suppressAutomaticTimestamp = true;
    try {
      return run();
    } finally {
      this.#suppressAutomaticTimestamp = previous;
    }
  }
}

function normalizeTag(tag: string): string {
  const normalized = tag.trim();
  if (!normalized) {
    throw new TypeError("Tag must not be empty");
  }
  return normalized;
}

function normalizeTags(tags: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const tag of tags) {
    const normalized = normalizeTag(tag);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }

  return result;
}

function normalizeStoredTags(values: readonly unknown[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const value of values) {
    if (typeof value !== "string") continue;
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }

  return result;
}

function sameStrings(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function assertInitialTimestamp(value: number, field: string): void {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${field} must be a finite timestamp`);
  }
}
