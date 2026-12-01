import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf } from "./odf.js";

for (const storage of [false, true]) {
  it(`distinguishes formula display paragraphs from typed caches (storage: ${storage})`, async () => {
    const cleanup: (() => void | Promise<void>)[] = [];
    const context: CapabilityContext = { signal: new AbortController().signal, own(close) { cleanup.push(close); },
      environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits,
      ...(storage ? { createWorkingStorage() {
        const backing = new Uint8Array(1024 * 1024); let end = 8;
        return { allocate(length: number) { const at = end; end += length; expect(end).toBeLessThan(backing.length); return at; },
          async read(at: number, length: number) { return backing.slice(at, at + length); },
          async write(at: number, bytes: Uint8Array) { backing.set(bytes, at); }, async close() {} };
      } } : {}) };
    const namespace = (name: string) => `urn:oasis:names:tc:opendocument:xmlns:${name}:1.0`;
    const cell = (type: string, paragraph: string, attributes = "") => `<table:table-cell table:formula="of:=ROWS([.A1:.A3])" office:value-type="${type}" ${attributes}>${paragraph}</table:table-cell>`;
    const cells = [cell("float", "<text:p/>"), cell("float", ""), cell("float", "<text:p>stale display</text:p>"),
      cell("string", "<text:p/>"), cell("string", "", `office:string-value=""`), cell("float", "<text:p/>", `office:value="3"`)];
    const body = `<table:table table:name="Data"><table:table-row>${cells.join("")}</table:table-row></table:table>`;
    const xml = `<office:document-content xmlns:office="${namespace("office")}" xmlns:table="${namespace("table")}" xmlns:text="${namespace("text")}"><office:body><office:spreadsheet>${body}</office:spreadsheet></office:body></office:document-content>`;
    const codec = createZipCodec(), limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
      maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
    const entry = await codec.makeZipEntry("content.xml", new TextEncoder().encode(xml),
      { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, context.signal);
    const bytes = await codec.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, context.signal);
    try {
      const book = await readOdf(bytes, context);
      expect(book.sheets[0]!.cells.map(cell => cell.cachedResult)).toEqual([
        undefined, undefined, undefined, { kind: "string", value: "" }, { kind: "string", value: "" }, { kind: "number", value: 3 }
      ]);
    } finally { for (const close of cleanup.reverse()) await close(); }
  });
}
