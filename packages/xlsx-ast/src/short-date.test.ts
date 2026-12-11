import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 100000 } };
const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000, maxMembers: 100,
  maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const zip = createZipCodec();

for (const edition of ["2006", "2008"] as const) {
  for (const scenario of ["original", "1900", "1904"] as const) {
    it(`preserves built-in short dates and custom formats (${edition}, ${scenario})`, async () => {
      const input = new Uint8Array(await readFile(new URL("./fixtures/short-date.xlsx", import.meta.url)));
      let book = await readXlsx(input, context);
      const sheet = book.sheets[0]!;
      expect(sheet.cells.find(cell => cell.row === 1 && cell.column === 0)?.format).toBe("[$-f8f2]m/d/yy");
      if (scenario !== "original") {
        book = { ...book, dateSystem: scenario, sheets: [{ ...sheet, cells: [...sheet.cells,
          { row: 1, column: 2, value: { kind: "number", value: 45293 }, format: "m/d/yy" },
          // Only the supported short-date magic code has a built-in mapping.
          { row: 1, column: 3, value: { kind: "number", value: 45293 }, format: "[$-f800]dddd, mmmm dd, yyyy" },
          { row: 4, column: 4, value: { kind: "string", value: "unrelated edit" } }
        ] }] };
      }
      const bytes = await createXlsxWriter(edition)(book, [], context);
      const archive = await zip.readZipArchive(bytes, limits, context.signal);
      const xml = async (name: string) => {
        let text = "";
        for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === name)!, limits, context.signal))
          text += new TextDecoder().decode(chunk);
        return parseXml(text);
      };
      const styles = await xml("xl/styles.xml"), worksheet = await xml("xl/worksheets/sheet1.xml");
      const xfs = styles.children.find(node => node.localName === "cellXfs")!.children;
      const formats = styles.children.find(node => node.localName === "numFmts")!.children;
      const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
      for (const [address, format] of [["A2", undefined], ["B2", "yyyy-mm-dd"],
        ...(scenario === "original" ? [] : [["C2", "m/d/yy"], ["D2", "[$-f800]dddd, mmmm dd, yyyy"]])] as const) {
        const cell = cells.find(node => node.attributes.some(a => a.localName === "r" && a.value === address))!;
        expect(cell.children.find(node => node.localName === "v")!.text).toBe("45293");
        const style = xfs[Number(cell.attributes.find(a => a.localName === "s")?.value ?? 0)]!;
        const id = style.attributes.find(a => a.localName === "numFmtId")!.value;
        if (format === undefined) expect(id).toBe("14");
        else {
          expect(id).not.toBe("14");
          expect(formats.find(node => node.attributes.some(a => a.localName === "numFmtId" && a.value === id))!
            .attributes.find(a => a.localName === "formatCode")!.value).toBe(format);
        }
      }
      expect(formats.some(node => node.attributes.some(a => a.value.includes("f8f2")))).toBe(false);
      const roundtrip = await readXlsx(bytes, context);
      expect(roundtrip.dateSystem).toBe(scenario === "1904" ? "1904" : "1900");
      if (scenario !== "original") expect(roundtrip.sheets[0]!.cells.find(cell => cell.row === 4 && cell.column === 4)?.value)
        .toEqual({ kind: "string", value: "unrelated edit" });
    });
  }
}
