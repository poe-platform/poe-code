import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readXlsx } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const extension = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

async function invoice(part: string, declarations: string, body?: string, strict = false) {
  const xml: Record<string, string> = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="t" Type="${rel}/styles" Target="styles.xml"/><Relationship Id="v" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/workbook.xml": `<x:workbook xmlns:x="${ss}" xmlns:r="${rel}"><x:sheets><x:sheet name="Invoices" sheetId="1" r:id="s"/></x:sheets></x:workbook>`,
    "xl/worksheets/sheet1.xml": `<x:worksheet xmlns:x="${ss}"><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" t="s"><x:v>1</x:v></x:c></x:row><x:row r="2"><x:c r="A2" t="s"><x:v>2</x:v></x:c><x:c r="B2" s="1"><x:v>300</x:v></x:c></x:row><x:row r="3"><x:c r="A3" t="s"><x:v>3</x:v></x:c><x:c r="B3" s="2"><x:v>300</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
    "xl/sharedStrings.xml": `<x:sst xmlns:x="${ss}"><x:si><x:t>Order</x:t></x:si><x:si><x:t>Total</x:t></x:si><x:si><x:t>North</x:t></x:si><x:si><x:t>South</x:t></x:si></x:sst>`,
    "xl/styles.xml": `<x:styleSheet xmlns:x="${ss}"><x:numFmts><x:numFmt numFmtId="164" formatCode="&quot;USD&quot;0.00"/><x:numFmt numFmtId="165" formatCode="&quot;EUR&quot;0.00"/></x:numFmts><x:cellXfs><x:xf numFmtId="0"/><x:xf numFmtId="164"/><x:xf numFmtId="165"/></x:cellXfs></x:styleSheet>`
  };
  xml[part] = body ?? xml[part]!.replace(`xmlns:x="${ss}"`, declarations);
  const zip = createZipCodec(), entries = [];
  const limits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
  for (const [name, text] of Object.entries(xml)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(strict ? text
    .split(ss).join("http://purl.oclc.org/ooxml/spreadsheetml/main")
    .split(rel).join("http://purl.oclc.org/ooxml/officeDocument/relationships") : text),
    { modified: new Date(0), mode: 0o644, directory: false, symlink: false, compression: "store" }, limits, context.signal));
  return zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, context.signal);
}

async function convert(input: Uint8Array, output = "saved.xlsx") {
  const fs = createMemoryFuseFileSystem(), errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/invoices.xlsx", input);
  await writeFuseFile(fs, "/existing.xlsx", new TextEncoder().encode("existing workbook"));
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["invoices.xlsx", output]), signal: context.signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    return { fs, result, errors: errors.join("") };
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
}

it("retains all six invoice cells from the reported workbook through ssconvert", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/namespace-invoices.xlsx", import.meta.url)));
  const { fs, result, errors } = await convert(input);
  expect(result.exitCode, errors).toBe(0);
  const book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
  expect(book.sheets[0]!.cells.map(cell => [cell.row, cell.column, ("value" in cell.value ? cell.value.value : undefined)])).toEqual([
    [0, 0, "Order"], [0, 1, "Total"], [1, 0, "North"], [1, 1, 300], [2, 0, "South"], [2, 1, 300]
  ]);
  expect(errors).not.toContain("Unexpected element");
});

for (const part of ["xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/sharedStrings.xml", "xl/styles.xml"]) {
  it.each([
    `xmlns:x14="${extension}" xmlns:x="${ss}"`,
    `xmlns:x="${ss}" xmlns:x14="${extension}"`,
    `xmlns:alias="${ss}" xmlns:x="${ss}"`
  ])(`preserves values and currency formats with namespace aliases in ${part}: %s`, async declarations => {
    const input = await invoice(part, declarations);
    const { fs, result, errors } = await convert(input);
    expect(result.exitCode, errors).toBe(0);
    for (const bytes of [input, await readFuseFile(fs, "/saved.xlsx")]) {
      const book = await readXlsx(bytes, context), cells = book.sheets[0]!.cells;
      expect(cells.map(cell => ("value" in cell.value ? cell.value.value : undefined))).toEqual(["Order", "Total", "North", 300, "South", 300]);
      expect(cells.filter(cell => cell.column === 1 && cell.row > 0).map(cell => cell.format)).toEqual(['"USD"0.00', '"EUR"0.00']);
    }
    expect(errors).not.toContain("Unexpected element");
  });
}

it("resolves nested prefixes and restores sibling bindings for elements and attributes", async () => {
  const input = await invoice("xl/worksheets/sheet1.xml", "", `<x:worksheet xmlns:x="${ss}" xmlns:r="${rel}" xmlns:y="urn:foreign"><x:sheetData><x:row>
    <y:c xmlns:y="${ss}" r="A1"><y:v>1</y:v></y:c>
    <x:c xmlns:x="urn:foreign" r="B1"><x:v>999</x:v></x:c>
    <x:c r="C1"><x:v>3</x:v></x:c>
    <y:c r="D1"><y:v>999</y:v></y:c>
    <c xmlns="${ss}" r="E1"><v>5</v></c>
    <c xmlns="" r="F1"><v>999</v></c>
    </x:row></x:sheetData></x:worksheet>`);
  const { fs, result, errors } = await convert(input);
  expect(result.exitCode, errors).toBe(0);
  for (const bytes of [input, await readFuseFile(fs, "/saved.xlsx")]) {
    expect((await readXlsx(bytes, context)).sheets[0]!.cells.map(cell => [cell.column, ("value" in cell.value ? cell.value.value : undefined)]))
      .toEqual([[0, 1], [2, 3], [4, 5]]);
  }
  const workbook = await invoice("xl/workbook.xml", "", `<x:workbook xmlns:x="${ss}" xmlns:r="urn:foreign"><x:sheets><x:sheet xmlns:r="${rel}" name="Invoices" r:id="s"/></x:sheets></x:workbook>`);
  expect((await readXlsx(workbook, context)).sheets[0]!.name).toBe("Invoices");
  const wrongAttribute = await invoice("xl/workbook.xml", "", `<x:workbook xmlns:x="${ss}" xmlns:r="${rel}"><x:sheets><x:sheet xmlns:r="urn:foreign" name="Invoices" r:id="s"/></x:sheets></x:workbook>`);
  await expect(readXlsx(wrongAttribute, context)).rejects.toThrow("missing worksheet relationship");
});

it.each(["saved.xlsx", "existing.xlsx", "invoices.xlsx"])("rejects an unrecognized worksheet without changing %s", async output => {
  const input = await invoice("xl/worksheets/sheet1.xml", 'xmlns:x="urn:unsupported"');
  const { fs, result, errors } = await convert(input, output);
  expect(result.exitCode).not.toBe(0);
  expect(errors).toContain("unsupported worksheet namespace");
  expect(await readFuseFile(fs, "/invoices.xlsx")).toEqual(input);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/existing.xlsx"))).toBe("existing workbook");
  await expect(readFuseFile(fs, "/saved.xlsx")).rejects.toThrow();
});

it.each(["strict", "transitional"])("preserves Shipment!A1 from the %s workbook through ssconvert", async edition => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/shipment-${edition}.xlsx`, import.meta.url)));
  const { fs, result, errors } = await convert(input);
  expect(result.exitCode, errors).toBe(0);
  for (const bytes of [input, await readFuseFile(fs, "/saved.xlsx")]) {
    const book = await readXlsx(bytes, context);
    expect(book.sheets).toHaveLength(1);
    expect(book.sheets[0]!.name).toBe("Shipment");
    expect(book.sheets[0]!.cells).toMatchObject([{ row: 0, column: 0, value: { kind: "number", value: 4250 } }]);
  }
});

it("preserves Strict shared strings and currency styles through ssconvert", async () => {
  const input = await invoice("xl/workbook.xml", `xmlns:x="${ss}"`, undefined, true);
  const { fs, result, errors } = await convert(input);
  expect(result.exitCode, errors).toBe(0);
  for (const bytes of [input, await readFuseFile(fs, "/saved.xlsx")]) {
    const book = await readXlsx(bytes, context), cells = book.sheets[0]!.cells;
    expect(cells.map(cell => ("value" in cell.value ? cell.value.value : undefined))).toEqual(["Order", "Total", "North", 300, "South", 300]);
    expect(cells.filter(cell => cell.column === 1 && cell.row > 0).map(cell => cell.format)).toEqual(['"USD"0.00', '"EUR"0.00']);
  }
  expect(errors).not.toContain("Unexpected element");
});


it.each(["_rels/.rels", "xl/_rels/workbook.xml.rels"])("rejects external Strict relationships in %s without replacing output", async part => {
  const type = part === "_rels/.rels" ? "officeDocument" : "worksheet";
  const input = await invoice(part, "", `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/${type}" Target="https://example.com/workbook.xml" TargetMode="External"/></Relationships>`, true);
  const { fs, result, errors } = await convert(input, "existing.xlsx");
  expect(result.exitCode).not.toBe(0);
  expect(errors).toContain(part === "_rels/.rels" ? "No workbook stream found" : "missing worksheet relationship");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/existing.xlsx"))).toBe("existing workbook");
});
