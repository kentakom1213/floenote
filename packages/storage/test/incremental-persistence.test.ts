import "fake-indexeddb/auto";

import { NoteProject } from "@floe-note/document";
import { describe, expect, it } from "vitest";
import { DexieWorkspaceStorage } from "../src/dexie-workspace-storage.js";
import type {
  WorkspaceStorageCrypto,
  WorkspaceStorageRecordContext,
} from "../src/workspace-storage.js";

function recordingCrypto() {
  const writes: { epoch: number; context: WorkspaceStorageRecordContext }[] = [];
  const crypto: WorkspaceStorageCrypto = {
    async encryptWorkspaceStoragePayload(_id, epoch, context, plaintext) {
      writes.push({ epoch, context });
      return Uint8Array.of(epoch, ...plaintext);
    },
    async decryptWorkspaceStoragePayload(_id, _context, envelope) {
      return { keyEpoch: envelope[0]!, plaintext: envelope.slice(1) };
    },
  };
  return { crypto, writes };
}

async function readDocumentRow(workspaceId: string, documentId: string) {
  const request = indexedDB.open("floe-note-workspaces");
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const get = db.transaction("documents").objectStore("documents")
      .get([workspaceId, documentId]);
    return await new Promise<unknown>((resolve, reject) => {
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
  } finally {
    db.close();
  }
}

describe("incremental Workspace persistence", () => {
  it("writes only records affected by local operations and rewrites all on epoch change", async () => {
    const storage = new DexieWorkspaceStorage();
    const { crypto, writes } = recordingCrypto();
    const { project } = await storage.createWorkspace("Incremental");
    const first = project.createDocument("First");
    const second = project.createDocument("Second");
    let stop = storage.watchWorkspace(project, crypto, 1);
    const contexts = () => writes.map((write) => write.context);
    const manifest = { kind: "manifest" };
    const firstContext = { kind: "document", documentId: first.id };
    const secondContext = { kind: "document", documentId: second.id };
    try {
      await storage.flushPendingWrites();
      expect(contexts()).toEqual(expect.arrayContaining([manifest, firstContext, secondContext]));
      expect(writes).toHaveLength(3);

      writes.length = 0;
      project.renameProject("Renamed workspace");
      await storage.flushPendingWrites();
      expect(contexts()).toEqual([manifest]);

      writes.length = 0;
      project.renameDocument(first.id, "Changed");
      await storage.flushPendingWrites();
      expect(writes.length).toBeGreaterThan(0);
      expect(contexts().every((context) =>
        context.kind === "document" && context.documentId === first.id,
      )).toBe(true);

      writes.length = 0;
      const third = project.createDocument("Third");
      const thirdContext = { kind: "document", documentId: third.id };
      await storage.flushPendingWrites();
      expect(contexts()).toEqual(expect.arrayContaining([manifest, thirdContext]));
      expect(writes).toHaveLength(2);

      writes.length = 0;
      project.deleteDocument(second.id);
      await storage.flushPendingWrites();
      expect(contexts()).toEqual([manifest]);
      expect(await readDocumentRow(project.id, second.id)).toBeDefined();

      writes.length = 0;
      project.restoreDocument(second.id);
      await storage.flushPendingWrites();
      expect(contexts()).toEqual([manifest]);

      stop();
      writes.length = 0;
      stop = storage.watchWorkspace(project, crypto, 2);
      await storage.flushPendingWrites();
      expect(writes).toHaveLength(4);
      expect(writes.every((write) => write.epoch === 2)).toBe(true);
      expect(contexts()).toEqual(expect.arrayContaining([
        manifest, firstContext, secondContext, thirdContext,
      ]));
      const reopened = (await storage.openWorkspace(project.id, crypto)).project;
      expect(reopened.name).toBe("Renamed workspace");
      expect(reopened.getDocument(first.id)?.title).toBe("Changed");
      expect(reopened.getDocument(second.id)?.title).toBe("Second");
      expect(reopened.getDocument(third.id)?.title).toBe("Third");
    } finally {
      stop();
      await storage.eraseAllLocalData();
    }
  });

  it("persists first imports once per document without rewriting existing documents", async () => {
    const source = NoteProject.create();
    const notes = Array.from({ length: 20 }, (_, index) =>
      source.createDocumentWithInitialState({
        title: `Note ${index}`,
        body: `Content ${index}`,
        createdAt: 1,
        updatedAt: 1,
        tags: [],
      }),
    );
    const storage = new DexieWorkspaceStorage();
    const { crypto, writes } = recordingCrypto();
    const target = await storage.initializeJoinedWorkspace(source.id, crypto, 1);
    const stop = storage.watchWorkspace(target, crypto, 1);
    try {
      await storage.flushPendingWrites();
      writes.length = 0;
      // A document can arrive before its manifest entry.
      target.importDocumentUpdate(notes[0]!.id, notes[0]!.exportUpdate());
      target.importManifestUpdate(source.exportManifestUpdate());
      for (const note of notes.slice(1)) {
        target.importDocumentUpdate(note.id, note.exportUpdate());
      }
      await storage.flushPendingWrites();
      const documentWrites = writes.flatMap(({ context }) =>
        context.kind === "document" ? [context.documentId] : [],
      );
      expect(documentWrites).toEqual(notes.map((note) => note.id));
      expect(writes.filter(({ context }) => context.kind === "manifest")).toHaveLength(1);

      writes.length = 0;
      notes[0]!.setTitle("Updated remotely");
      target.importDocumentUpdate(notes[0]!.id, notes[0]!.exportUpdate());
      await storage.flushPendingWrites();
      expect(writes.length).toBeGreaterThan(0);
      expect(writes.every(({ context }) =>
        context.kind === "document" && context.documentId === notes[0]!.id,
      )).toBe(true);

      await storage.completeJoinedWorkspaceBootstrap(source.id);
      const reopened = (await storage.openWorkspace(source.id, crypto)).project;
      expect(reopened.getAllDocuments()).toHaveLength(notes.length);
      for (const note of notes) {
        expect(reopened.getDocument(note.id)?.title).toBe(note.title);
        expect(reopened.getDocument(note.id)?.bodyText).toBe(note.bodyText);
      }
    } finally {
      stop();
      await storage.eraseAllLocalData();
    }
  });

  it("removes local and remotely purged rows and ignores stale edits", async () => {
    const storage = new DexieWorkspaceStorage();
    const { crypto, writes } = recordingCrypto();
    const { project } = await storage.createWorkspace("Purge");
    const local = project.createDocument("Local");
    const remote = project.createDocument("Remote");
    const stop = storage.watchWorkspace(project, crypto, 1);
    try {
      await storage.flushPendingWrites();
      const peer = NoteProject.fromSnapshot(
        project.id,
        project.exportManifestSnapshot(),
        [],
      );

      // Queue an edit, then purge before the queue can consume it.
      local.setTitle("Queued edit");
      project.deleteDocument(local.id);
      project.purgeDocument(local.id);
      peer.importManifestUpdate(project.exportManifestUpdate());
      peer.deleteDocument(remote.id);
      peer.purgeDocument(remote.id);
      project.importManifestUpdate(peer.exportManifestUpdate());
      await storage.flushPendingWrites();
      expect(await readDocumentRow(project.id, local.id)).toBeUndefined();
      expect(await readDocumentRow(project.id, remote.id)).toBeUndefined();

      writes.length = 0;
      local.setTitle("Detached local edit");
      remote.setTitle("Detached remote edit");
      await storage.flushPendingWrites();
      expect(writes).toEqual([]);

      const reopened = (await storage.openWorkspace(project.id, crypto)).project;
      expect(reopened.getAllDocuments()).toEqual([]);
      expect(reopened.isDocumentPurged(local.id)).toBe(true);
      expect(reopened.isDocumentPurged(remote.id)).toBe(true);
    } finally {
      stop();
      await storage.eraseAllLocalData();
    }
  });
});
