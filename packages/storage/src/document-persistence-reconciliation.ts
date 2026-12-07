import type { NoteDocument, NoteProject } from "@floe-note/document";
import { parseDocumentId } from "@floe-note/domain";

export function filterLoadableDocumentRows<T extends { documentId: string }>(
  project: NoteProject,
  rows: readonly T[],
): T[] {
  return rows.filter(
    (row) => !project.isDocumentPurged(parseDocumentId(row.documentId)),
  );
}

export function staleDocumentRowIds<T extends { documentId: string }>(
  currentDocuments: readonly NoteDocument[],
  rows: readonly T[],
): string[] {
  const currentIds = new Set(
    currentDocuments.map((document) => document.id as string),
  );
  return rows
    .filter((row) => !currentIds.has(row.documentId))
    .map((row) => row.documentId);
}
