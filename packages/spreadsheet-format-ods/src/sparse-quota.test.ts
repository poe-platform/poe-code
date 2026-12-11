import { expect, it } from "vitest";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem, readFuseDirectory, type FuseFileHandle } from "@poe-code/safe-fs/core";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { readOdfWorkbookSource } from "./odf.js";

it.each(["success", "write failure", "cancellation"])("keeps repeated empty rows compact and retires scratch after %s", async mode => {
  const bytes = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
    <office:automatic-styles><style:style style:name="box" style:family="table-cell"><style:table-cell-properties fo:background-color="#ff0000"/></style:style></office:automatic-styles>
    <office:body><office:spreadsheet><table:table table:name="Sparse">
    <table:table-row table:number-rows-repeated="2"><table:table-cell table:style-name="box" table:number-columns-repeated="3"/></table:table-row>
    <table:table-row table:number-rows-repeated="1048573"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>
    <table:table-row><table:table-cell office:value-type="float" office:value="42"/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const memory = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(memory, { maxOpenFiles: 32, maxFileBytes: 100 * 1024 * 1024 });
  const controller = new AbortController(), reason = new Error(mode), handles = new Set<FuseFileHandle>();
  const create = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), write = fs.write!.bind(fs);
  let peak = 0, acquired = 0;
  fs.createAnonymous = async (...args) => { const entry = await create(...args); handles.add(entry.fh); acquired++; return entry; };
  fs.release = async (...args) => { await release(...args); handles.delete(args[1]); };
  fs.write = async (ino, fh, offset, value, options) => {
    peak = Math.max(peak, Number(offset) + value.length);
    if (mode === "write failure") throw reason;
    const written = await write(ino, fh, offset, value, options);
    if (mode === "cancellation") controller.abort(reason);
    return written;
  };
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{
    id: "ods", description: "ODS", extensions: ["ods"], async readSource(input, context) {
      const source = await readOdfWorkbookSource(input, context);
      if (!source || !("metadata" in source)) throw new Error("Expected stored ODS source");
      const sheet = source.metadata.sheets[0]!;
      expect(sheet.size?.rows).toBe(1048576);
      const cells = [];
      for await (const cell of source.cells(sheet.id)) cells.push(cell);
      expect(cells).toMatchObject([{ row: 1048575, column: 0, value: { kind: "number", value: 42 } }]);
      expect(cells).toHaveLength(1);
      const blanks = sheet.unsupportedRecords!.filter(record => record.kind === "table-cell");
      expect(blanks).toHaveLength(1);
      expect(blanks[0]!.data).toMatchObject({ row: 0, column: 0, rows: 2, columns: 3, styleName: "box", style: { gnumeric: expect.anything() } });
      return source.metadata;
    }
  }] });
  try {
    const result = engine.readWorkbook({ kind: "range", source: { size: bytes.length,
      async read(position, length) { return bytes.subarray(position, position + length); } } }, { importType: "ods" }, { signal: controller.signal });
    if (mode === "success") await result;
    else await expect(result).rejects.toBe(reason);
  } finally { await engine.dispose(); }
  expect(peak).toBeLessThan(1024 * 1024);
  expect(acquired).toBeGreaterThan(0);
  expect(handles.size).toBe(0);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
  await fs.destroy?.(); await memory.destroy?.();
});
