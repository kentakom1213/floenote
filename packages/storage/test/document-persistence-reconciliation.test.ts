import { describe, expect, it } from "vitest";

import { NoteProject } from "@floe-note/document";

import {
  filterLoadableDocumentRows,
  staleDocumentRowIds,
} from "../src/document-persistence-reconciliation.js";

describe("purged document persistence reconciliation", () => {
  it("marks a purged encrypted document row as stale so persistence deletes it", () => {
    const project = NoteProject.create();
    const document = project.createDocument("Purge row");
    project.deleteDocument(document.id);
    project.purgeDocument(document.id);

    const rows = [
      {
        documentId: document.id,
        encryptedSnapshot: Uint8Array.of(1, 2, 3),
      },
    ];

    expect(staleDocumentRowIds(project.getAllDocuments(), rows)).toEqual([
      document.id,
    ]);
  });

  it("keeps deleted-but-restorable document rows", () => {
    const project = NoteProject.create();
    const document = project.createDocument("Trash row");
    project.deleteDocument(document.id);

    const rows = [{ documentId: document.id }];

    expect(staleDocumentRowIds(project.getAllDocuments(), rows)).toEqual([]);
  });

  it("ignores a stale encrypted row when the manifest says the document is purged", () => {
    const source = NoteProject.create();
    const document = source.createDocument("Stale row");
    source.deleteDocument(document.id);
    source.purgeDocument(document.id);

    const reloadedManifest = NoteProject.fromSnapshot(
      source.id,
      source.exportManifestSnapshot(),
      [],
    );
    const rows = [
      {
        documentId: document.id,
        encryptedSnapshot: Uint8Array.of(9, 9, 9),
      },
    ];

    expect(filterLoadableDocumentRows(reloadedManifest, rows)).toEqual([]);
  });

  it("still loads rows for active and deleted documents", () => {
    const project = NoteProject.create();
    const active = project.createDocument("Active");
    const deleted = project.createDocument("Deleted");
    project.deleteDocument(deleted.id);

    const rows = [
      { documentId: active.id },
      { documentId: deleted.id },
    ];

    expect(filterLoadableDocumentRows(project, rows)).toEqual(rows);
  });

  it("rejects a stale reference after purge but keeps restorable notes", () => {
    const project = NoteProject.create();
    const document = project.createDocument("Queued");
    expect(project.hasDocumentReference(document)).toBe(true);
    project.deleteDocument(document.id);
    expect(project.hasDocumentReference(document)).toBe(true);
    project.purgeDocument(document.id);
    expect(project.hasDocumentReference(document)).toBe(false);
  });
});
