import { expect, it, vi } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createEngine, defaultSsconvertLimits, type CapabilityContext, type Codec } from "@poe-code/spreadsheet-engine";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./xlsx.js";

const signal = new AbortController().signal;
const context: CapabilityContext = { signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

function fixture(cells: string) {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const parts = {
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
    "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="book" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="data"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="data" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1">${cells}</row></sheetData></worksheet>`
  };
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

const cases = [
  { name: "arithmetic", cells: '<c r="A1"><f>1+1</f></c>' },
  { name: "NOW", cells: '<c r="A1"><f>NOW()</f></c>' },
  { name: "RAND", cells: '<c r="A1"><f>RAND()</f></c>' },
  { name: "cached NOW beside uncached arithmetic", cells: '<c r="A1"><f>NOW()</f><v>99</v></c><c r="B1"><f>1+1</f></c>' },
  { name: "mixed cache types", cells: '<c r="A1"><f>1+1</f></c><c r="B1"><f>1+1</f><v>99</v></c><c r="C1" t="b"><f>TRUE()</f><v>0</v></c><c r="D1" t="str"><f>"new"</f><v>old</v></c><c r="E1" t="e"><f>1+1</f><v>#DIV/0!</v></c><c r="F1" t="str"><f>"new"</f><v></v></c>' }
];

for (const edition of ["2006", "2008"] as const) {
  const codec: Codec = { id: "xlsx", description: "XLSX", extensions: ["xlsx"], read: readXlsx,
    readWorkbookSource: (source, ctx) => readXlsx(source, ctx, true),
    write: createXlsxWriter(edition), writeStream: createXlsxStreamWriter(edition),
    writeWorkbookSource: createXlsxStreamWriter(edition) };

  for (const streaming of [false, true]) it.each(cases)(
    `transcodes $name without evaluating formulas (${edition}, streaming=${streaming})`, async ({ cells }) => {
      const input = fixture(cells);
      const before = await readXlsx(input, context);
      const chunks: Uint8Array[] = [];
      const engine = createEngine({ codecs: [codec], filesystem: {
        async read() { return [input]; }, async write(_uri, bytes) { chunks.push(bytes); }
      } });
      try {
        await engine.transcode({ input: { kind: "stream", filename: "input.xlsx", source: [input] },
          importType: "xlsx", exportType: "xlsx", destination: streaming
            ? { kind: "stream", sink: { async write(bytes) { chunks.push(bytes); } } }
            : { kind: "resource", uri: "/output.xlsx" }
        }, { signal });
        const after = await readXlsx(Buffer.concat(chunks), context);
        const xml = new TextDecoder().decode(readZipArchiveEntries(Buffer.concat(chunks)).get("xl/worksheets/sheet1.xml"));
        expect(xml.match(/<v[/>]/g)?.length ?? 0).toBe(before.sheets[0]!.cells.filter(cell => cell.cachedResult !== undefined).length);
        expect(after.sheets[0]!.cells.map(({ formula, value, cachedResult }) => ({ formula, value, cachedResult })))
          .toEqual(before.sheets[0]!.cells.map(({ formula, value, cachedResult }) => ({ formula, value, cachedResult })));
      } finally { await engine.dispose(); }
    }
  );

  it(`uses clock only for metadata and never consumes random during transcode (${edition})`, async () => {
    const clock = { now: vi.fn(() => Date.UTC(2024, 0, 1)) }, random = { next: vi.fn(() => 0.25) };
    const engine = createEngine({ codecs: [codec], clock, random });
    try {
      for (const cells of ['<c r="A1"><f>NOW()</f><v>99</v></c>', '<c r="A1"><f>NOW()</f></c><c r="B1"><f>RAND()</f></c>']) {
        clock.now.mockClear(); random.next.mockClear();
        await engine.transcode({ input: { kind: "stream", source: [fixture(cells)] },
          importType: "xlsx", exportType: "xlsx", destination: { kind: "stream", sink: { async write() {} } }
        }, { signal });
        expect(clock.now).toHaveBeenCalledTimes(1);
        expect(random.next).not.toHaveBeenCalled();
      }
    } finally { await engine.dispose(); }
  });

  it(`still calculates absent caches for direct XLSX export (${edition})`, async () => {
    const book = await readXlsx(fixture('<c r="A1"><f>1+1</f></c><c r="B1"><f>1+1</f><v>99</v></c>'), context);
    const saved = await readXlsx(await createXlsxWriter(edition)(book, [], context), context);
    expect(saved.sheets[0]!.cells.map(cell => cell.cachedResult)).toEqual([
      { kind: "number", value: 2 }, { kind: "number", value: 99 }
    ]);
  });

  it.each([false, true])(`still calculates missing caches and honors recalc=%s (${edition})`, async recalc => {
    const input = fixture('<c r="A1"><f>1+1</f></c><c r="B1"><f>1+1</f><v>99</v></c>');
    const chunks: Uint8Array[] = [];
    const engine = createEngine({ codecs: [codec] });
    try {
      await engine.convert({ input: { kind: "stream", source: [input] }, importType: "xlsx", exportType: "xlsx", recalc,
        destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes); } } }
      }, { signal });
      const book = await readXlsx(Buffer.concat(chunks), context);
      expect(book.sheets[0]!.cells.map(cell => cell.cachedResult)).toEqual([
        { kind: "number", value: 2 }, { kind: "number", value: recalc ? 2 : 99 }
      ]);
    } finally { await engine.dispose(); }
  });
}
