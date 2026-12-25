import { describe, expect, it } from "vitest";

import { NoteDocument } from "@floe-note/document";
import { createDocumentId } from "@floe-note/domain";

import {
  navigationDocumentSnapshot,
  observedDocumentSnapshot,
} from "../src/document-display-snapshots.js";

function insertBodyText(document: NoteDocument, text: string): void {
  const binding = document.getEditorBinding();
  const body = binding.getText(binding.doc);
  body.insert(body.length, text);
  binding.doc.commit();
}

describe("document display snapshots", () => {
  it("does not refresh navigation for body-only changes, but does for metadata", async () => {
    const document = NoteDocument.create(createDocumentId(), "Initial", 100);
    const initial = navigationDocumentSnapshot(document);

    insertBodyText(document, "first");
    expect(navigationDocumentSnapshot(document)).toBe(initial);

    // Updated-at metadata is a separate commit after the local body edit.
    await Promise.resolve();
    expect(navigationDocumentSnapshot(document)).not.toBe(initial);

    const beforeTitle = navigationDocumentSnapshot(document);
    document.setTitle("Renamed");
    expect(navigationDocumentSnapshot(document)).not.toBe(beforeTitle);

    const beforeTags = navigationDocumentSnapshot(document);
    document.setTags(["research"]);
    expect(navigationDocumentSnapshot(document)).not.toBe(beforeTags);
  });

  it("only refreshes App for selected title or replication status changes", () => {
    const document = NoteDocument.create(createDocumentId(), "Initial", 100);
    const confirmed = { frontiers: document.captureHistoryFrontiers() };
    const originalWithoutPeers = observedDocumentSnapshot(document, []);
    const originalWithPeer = observedDocumentSnapshot(document, [confirmed]);

    insertBodyText(document, "a");
    expect(observedDocumentSnapshot(document, [])).toBe(originalWithoutPeers);
    expect(observedDocumentSnapshot(document, [confirmed])).not.toBe(originalWithPeer);

    const staleSnapshot = observedDocumentSnapshot(document, [confirmed]);
    insertBodyText(document, "b");
    expect(observedDocumentSnapshot(document, [confirmed])).toBe(staleSnapshot);

    document.setTitle("Renamed");
    expect(observedDocumentSnapshot(document, [])).not.toBe(originalWithoutPeers);
    expect(observedDocumentSnapshot(document, [confirmed])).not.toBe(staleSnapshot);
  });
});
