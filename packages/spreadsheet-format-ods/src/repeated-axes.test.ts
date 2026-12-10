import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf, readOdfWorkbookSource } from "./odf.js";

it("stores repeated ODF axes as runs while replaying every size, style and hidden flag", async () => {
  const signal = new AbortController().signal;
  const context: CapabilityContext = { signal, limits: defaultSsconvertLimits, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } };
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">
    <office:automatic-styles><style:style style:name="column" style:family="table-column"><style:table-column-properties style:column-width="1in"/></style:style>
    <style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="0.25in"/></style:style></office:automatic-styles>
    <office:body><office:spreadsheet><table:table table:name="Data">
      <table:table-column table:style-name="column" table:number-columns-repeated="4096"/>
      <table:table-column table:visibility="collapse"/>
      <table:table-row table:style-name="row" table:number-rows-repeated="64"><table:table-cell table:number-columns-repeated="4097"/></table:table-row>
      <table:table-row table:visibility="collapse"><table:table-cell office:value-type="float" office:value="42"/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`;
  const zip = createZipCodec(), limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000, maxMembers: 10,
    maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
  const entry = await zip.makeZipEntry("content.xml", new TextEncoder().encode(xml),
    { modified: new Date(0), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, signal);
  const bytes = await zip.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const expected = (await readOdf(bytes, context)).sheets[0]!;
  const fs = createMemoryFuseFileSystem();
  let writes = 0;
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{
    id: "fixture", description: "fixture", extensions: [], async readSource(input, ctx) {
      const source = await readOdfWorkbookSource(input, { ...ctx, createWorkingStorage() {
        const storage = ctx.createWorkingStorage!();
        return { ...storage, async write(position, data) { writes++; await storage.write(position, data); } };
      } });
      if (!source || !("metadata" in source)) throw new Error("Expected ODF source");
      expect(writes).toBeLessThan(300);
      expect(source.metadata.sheets[0]).toEqual({ ...expected, cells: [], rows: [], columns: [] });
      for (let pass = 0; pass < 2; pass++) {
        for (const kind of ["rows", "columns"] as const) {
          let index = 0;
          for await (const axis of source.axes!("Data", kind)) {
            expect(axis).toEqual(expected[kind]![index++]);
            Object.assign(axis, { index: -1 });
          }
          expect(index).toBe(expected[kind]!.length);
        }
      }
      return source.metadata;
    }
  }] });
  try {
    await engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } } },
      { importType: "fixture" }, { signal });
  } finally { await engine.dispose(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
