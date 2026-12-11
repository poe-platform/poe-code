import { expect, it } from "vitest";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createXlsxWriter, createXlsxStreamWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const attr = (node: ReturnType<typeof parseXml>, name: string) => node.attributes.find(a => a.name === name)?.value;
const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relationship = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageNamespace = "http://schemas.openxmlformats.org/package/2006/relationships";

for (const outline of [undefined, "0"]) for (const collapsed of [undefined, "0", "1", "false", "true"]) {
  for (const streaming of [false, true]) for (const edit of [false, true]) {
    it(`preserves row collapse (outline: ${outline}, collapsed: ${collapsed}, streaming: ${streaming}, edit: ${edit})`, async () => {
      const hidden = collapsed === "1" || collapsed === "true";
      const parts = {
        "_rels/.rels": `<Relationships xmlns="${packageNamespace}"><Relationship Id="w" Type="${relationship}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        "xl/workbook.xml": `<workbook xmlns="${namespace}" xmlns:r="${relationship}"><sheets><sheet name="Outline" sheetId="1" r:id="s"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${packageNamespace}"><Relationship Id="s" Type="${relationship}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
        "xl/worksheets/sheet1.xml": `<worksheet xmlns="${namespace}"><sheetData>
          <row r="1"><c r="A1"><v>1</v></c></row>
          <row r="2" hidden="${hidden ? 1 : 0}" outlineLevel="1"><c r="A2"><v>2</v></c></row>
          <row r="3" hidden="${hidden ? 1 : 0}" outlineLevel="1"><c r="A3"><v>3</v></c></row>
          <row r="4"${outline === undefined ? "" : ` outlineLevel="${outline}"`}${collapsed === undefined ? "" : ` collapsed="${collapsed}"`}><c r="A4"><v>5</v></c></row>
        </sheetData></worksheet>`
      };
      const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) =>
        [name, new TextEncoder().encode(xml)])));
      async function roundtrip(source: Parameters<typeof readXlsx>[0], ctx: CapabilityContext) {
        const book = await readXlsx(source, ctx), sheet = book.sheets[0]!;
        const edited = { ...book, sheets: [{ ...sheet, cells: sheet.cells.map(cell =>
          edit && cell.row === 0 ? { ...cell, value: { kind: "number" as const, value: 99 } } : cell) }] };
        for (const edition of ["2006", "2008"] as const) {
          let output: Uint8Array;
          if (streaming) {
            const chunks: Uint8Array[] = [];
            for await (const chunk of createXlsxStreamWriter(edition)(edited, [], ctx)) chunks.push(chunk);
            output = Buffer.concat(chunks);
          } else output = await createXlsxWriter(edition)(edited, [], ctx);
          const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")!));
          const rows = xml.children.find(node => node.localName === "sheetData")!.children;
          const summary = rows.find(row => attr(row, "r") === "4")!;
          expect(attr(summary, "collapsed")).toBe(hidden ? "1" : undefined);
          expect(Number(attr(summary, "outlineLevel") ?? 0)).toBe(0);
          expect(attr(summary, "hidden")).toBeUndefined();
          for (const index of ["2", "3"]) {
            const row = rows.find(row => attr(row, "r") === index)!;
            expect(attr(row, "hidden")).toBe(hidden ? "1" : undefined);
            expect(attr(row, "outlineLevel")).toBe("1");
          }
          const reopened = await readXlsx(output, context);
          expect(reopened.sheets[0]!.rows?.find(row => row.index === 3)).toMatchObject({ collapsed: hidden, outlineLevel: 0, hidden: false });
          expect(reopened.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })))
            .toEqual(edited.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })));
        }
        return book;
      }
      if (!streaming) await roundtrip(input, context);
      else {
        const engine = createEngine({ workingFiles: { fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384 },
          codecs: [{ id: "fixture", description: "", extensions: [], readSource: roundtrip }] });
        try {
          await engine.readWorkbook({ kind: "stream", source: [input] }, { importType: "fixture" }, { signal: context.signal });
        } finally { await engine.dispose(); }
      }
    });
  }
}
