import type { NoteDocument } from "@floe-note/document";

// Only changes to metadata used for navigation should rerender the workspace.
// The CodeMirror view and search cache observe body changes separately.
export function navigationDocumentSnapshot(document: NoteDocument): string {
  return JSON.stringify([
    document.title,
    document.tags,
    document.createdAt,
    document.updatedAt,
  ]);
}

// App only needs the selected title and replication indicators from a document.
// The replication indicator can change from current to stale after a body edit.
export function observedDocumentSnapshot(
  document: NoteDocument | undefined,
  observations: readonly { frontiers: Uint8Array }[],
): string {
  if (!document) return "";

  return JSON.stringify([
    document.title,
    observations.map(({ frontiers }) =>
      document.matchesHistoryFrontiers(frontiers),
    ),
  ]);
}
