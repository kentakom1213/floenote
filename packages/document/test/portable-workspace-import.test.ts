import { describe, expect, it } from "vitest";
import { createPortableWorkspaceExport, parsePortableWorkspaceImport, parsePortableWorkspaceFiles } from "../src/index.js";
import { decodeStoredZip } from "../src/zip-reader.js";

const exportedAt = Date.UTC(2026, 10, 27);
const source = {
  name: "Personal",
  projects: [
    { name: "Research", documents: [{ title: "Paper", body: "# Paper\n", createdAt: 100, updatedAt: 200, tags: ["one"] }] },
    { name: "Research", documents: [] },
  ],
};
const archive = createPortableWorkspaceExport(source, { exportedAt }).archive;
const entries = decodeStoredZip(archive);

describe("portable Workspace import", () => {
  it("round-trips ZIP and extracted files", () => {
    expect(parsePortableWorkspaceImport(archive)).toEqual({ ...source, exportedAt });
    expect(parsePortableWorkspaceFiles(entries)).toEqual({ ...source, exportedAt });
  });
  it("matches normalized Project directories and Markdown paths in extracted files", () => {
    for (const form of ["NFC", "NFD"] as const) {
      const unicodeSource = {
        name: "Personal",
        projects: [{
          name: "ガイド".normalize(form),
          documents: [{
            title: "エクサウィザーズ".normalize(form),
            body: "ガ".normalize("NFD"),
            createdAt: 100,
            updatedAt: 200,
            tags: [],
          }],
        }],
      };
      const exported = createPortableWorkspaceExport(unicodeSource, { exportedAt });
      const extracted = decodeStoredZip(exported.archive).map((entry) => ({
        ...entry,
        path: entry.path.normalize(form === "NFC" ? "NFD" : "NFC"),
      }));

      expect(parsePortableWorkspaceFiles(extracted)).toEqual({ ...unicodeSource, exportedAt });
    }
  });
  it("rejects canonically equivalent Workspace file paths and Project references", () => {
    const unicodeArchive = createPortableWorkspaceExport({
      name: "Personal",
      projects: [{ name: "ガイド", documents: [] }],
    }, { exportedAt }).archive;
    const extracted = decodeStoredZip(unicodeArchive);
    const projectManifest = extracted.find(({ path }) => path.startsWith("projects/"))!;
    expect(() => parsePortableWorkspaceFiles([
      ...extracted,
      { ...projectManifest, path: projectManifest.path.normalize("NFD") },
    ])).toThrow("Duplicate Workspace file path:");

    const root = JSON.parse(new TextDecoder().decode(extracted[0]!.data));
    const path = root.projects[0].path as string;
    root.projects.push({ path: path.normalize("NFD") });
    expect(() => parsePortableWorkspaceFiles([
      { path: "manifest.json", data: new TextEncoder().encode(JSON.stringify(root)) },
      ...extracted.slice(1),
    ])).toThrow("Duplicate Project path:");
  });
  it("rejects a missing Note or Project manifest", () => {
    expect(() => parsePortableWorkspaceFiles(entries.filter(({ path }) => !path.endsWith(".md")))).toThrow();
    expect(() => parsePortableWorkspaceFiles(entries.filter(({ path }) => path !== "projects/Research (2)/manifest.json"))).toThrow();
  });
  it("rejects duplicate and unsafe paths", () => {
    expect(() => parsePortableWorkspaceFiles([...entries, entries[0]!])).toThrow("Duplicate");
    expect(() => parsePortableWorkspaceFiles([...entries, { path: "../bad", data: new Uint8Array() }])).toThrow("Invalid");
  });
  it("rejects an unsupported format version or duplicate Project references", () => {
    const root = JSON.parse(new TextDecoder().decode(entries[0]!.data));
    const rest = entries.slice(1);
    const parse = (manifest: unknown) => parsePortableWorkspaceFiles([{ path: "manifest.json", data: new TextEncoder().encode(JSON.stringify(manifest)) }, ...rest]);
    expect(() => parse({ ...root, formatVersion: 2 })).toThrow("formatVersion");
    expect(() => parse({ ...root, projects: [root.projects[0], root.projects[0]] })).toThrow("Duplicate");
  });
});
