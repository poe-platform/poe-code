import { expect, it } from "vitest";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { createZipCodec } from "@poe-code/office-package";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

function input(settings: string) {
  return createStoredZipArchive({ "content.xml": new TextEncoder().encode(
    `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
      xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
      xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"
      xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2">
      <office:automatic-styles>
        <number:number-style style:name="decimal"><number:number number:decimal-places="2" number:min-integer-digits="1"/></number:number-style>
        <style:style style:name="rounded" style:family="table-cell" style:data-style-name="decimal"/>
      </office:automatic-styles><office:body><office:spreadsheet>${settings}
        <table:table table:name="Sheet1"><table:table-row>
          <table:table-cell table:style-name="rounded" table:formula="of:=[.C1]/3"/>
          <table:table-cell table:formula="of:=[.A1]*10000"/>
          <table:table-cell office:value-type="float" office:value="1"/>
        </table:table-row></table:table>
      </office:spreadsheet></office:body></office:document-content>`
  ) });
}

it.each([
  ["", true],
  ["<table:calculation-settings/>", true],
  ['<table:calculation-settings xmlns:other="urn:other" other:precision-as-shown="true"/>', true],
  ...["true", "false", "1", "0"].map(value => [
    `<table:calculation-settings table:precision-as-shown="${value}"/>`, value === "false" || value === "0"
  ] as const)
] as const)("imports precision with %s", async (settings, fullPrecision) => {
  const book = await readOdf(input(settings), context);
  expect(book.fullPrecision).toBe(fullPrecision);
  expect(book.sheets[0]!.cells[0]!.cachedResult).toBeUndefined();
  // Independently expected decimals: round(1/3, 2) = 0.33; round(2/3, 2) = 0.67.
  for (const [source, rounded, dependent] of [[1, 0.33, 3300], [2, 0.67, 6700]] as const) {
    const edited: Workbook = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
      cells: sheet.cells.map(cell => cell.column === 2 ? { ...cell, value: { kind: "number", value: source } } : cell)
    })) };
    const calculated = recalculateWorkbook(edited, context, true);
    const cells = calculated.sheets[0]!.cells;
    expect(cells[0]).toMatchObject({ formula: "=C1/3", format: "0.00", value: { kind: "number", value: fullPrecision ? source / 3 : rounded } });
    expect(cells[1]).toMatchObject({ formula: "=A1*10000", value: { kind: "number", value: fullPrecision ? source / 3 * 10000 : dependent } });
  }
});

it.each(["TRUE", "yes", "2", ""])("rejects invalid precision-as-shown=%s", async value => {
  await expect(readOdf(input(`<table:calculation-settings table:precision-as-shown="${value}"/>`), context))
    .rejects.toMatchObject({ code: "io", message: "E Invalid OpenDocument: invalid precision as shown setting" });
});

for (const profile of ["strict", "extended"] as const) it.each([false, true, undefined])(
  `${profile} exports fullPrecision=%s and preserves dependent calculations`, async fullPrecision => {
    const imported = await readOdf(input(""), context);
    const { fullPrecision: ignoredPrecision, ...metadata } = imported;
    const book = recalculateWorkbook({ ...metadata, ...(fullPrecision === undefined ? {} : { fullPrecision }) }, context, true);
    const bytes = await createOdfWriter(profile)(book, [], context);
    const zip = createZipCodec(), limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
      maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
    const archive = await zip.readZipArchive(bytes, limits, context.signal);
    let content = "";
    for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === "content.xml")!, limits, context.signal))
      content += new TextDecoder().decode(chunk);
    expect(content).toContain(`table:precision-as-shown="${fullPrecision === false}"`);
    const reopened = await readOdf(bytes, context);
    expect(reopened.fullPrecision).toBe(fullPrecision !== false);
    expect(reopened.sheets[0]!.cells[0]).toMatchObject({ formula: "=C1/3", format: "0.00" });
    expect(reopened.sheets[0]!.cells[1]).toMatchObject({ formula: "=A1*10000", cachedResult: book.sheets[0]!.cells[1]!.value });
    expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells.map(cell => cell.value))
      .toEqual(book.sheets[0]!.cells.map(cell => cell.value));
  }
);
