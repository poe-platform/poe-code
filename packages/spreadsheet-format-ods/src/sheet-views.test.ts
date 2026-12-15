import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast/xlsx";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/sheet-views/${name}`, import.meta.url)));

async function part(bytes: Uint8Array, name: string) {
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  const chunks: Uint8Array[] = [];
  for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === name)!, limits, context.signal)) chunks.push(chunk);
  return parseXml(Buffer.concat(chunks).toString());
}

async function xlsxView(book: Workbook, index = 1) {
  const root = await part(await createXlsxWriter("2006")(book, [], context), `xl/worksheets/sheet${index}.xml`);
  const view = root.children.find(node => node.localName === "sheetViews")!.children[0]!;
  return { view: Object.fromEntries(view.attributes.map(a => [a.localName, a.value])),
    pane: Object.fromEntries((view.children.find(node => node.localName === "pane")?.attributes ?? []).map(a => [a.localName, a.value])) };
}

function cells(book: Workbook) {
  return book.sheets[0]!.cells.filter(cell => cell.value?.kind !== "blank").map(cell => ({
    row: cell.row, column: cell.column, value: cell.value, formula: cell.formula
  }));
}

// Recorded with Gnumeric 1.12.56; no native subprocess is needed in unit tests.
it.each([["row", 0, 2, "A3"], ["column", 1, 0, "B1"], ["both", 1, 2, "B3"]] as const)(
  "preserves %s panes, zoom, gridlines and cells across XLSX and native ODS", async (name, x, y, topLeft) => {
    const source = recalculateWorkbook(await readXlsx(fixture(`ods-view-${name}.xlsx`), context), context, true);
    const expected = { view: { zoomScale: "75", showGridLines: "0" },
      pane: { state: "frozen", xSplit: String(x), ySplit: String(y), topLeftCell: topLeft } };
    expect(await xlsxView(source)).toMatchObject(expected);
    for (const profile of ["strict", "extended"] as const) {
      const bytes = await createOdfWriter(profile)(source, [], context);
      const settings = await part(bytes, "settings.xml");
      const viewSet = settings.children[0]!.children.find(node => node.attributes.some(a => a.value === "ooo:view-settings"));
      expect(viewSet).toBeDefined();
      const table = viewSet!.children[0]!.children[0]!.children.find(node => node.attributes.some(a => a.value === "Tables"))!.children[0]!;
      const values = Object.fromEntries(table.children.map(node => [node.attributes.find(a => a.localName === "name")!.value, node.text]));
      expect(values).toMatchObject({ HorizontalSplitMode: "2", VerticalSplitMode: "2",
        HorizontalSplitPosition: String(x), VerticalSplitPosition: String(y), ZoomValue: "75", ShowGrid: "false" });
      const reopened = await readOdf(bytes, context);
      expect(await xlsxView(reopened)).toMatchObject(expected);
      expect(cells(reopened)).toEqual(cells(source));
    }
    const native = await readOdf(fixture(`ods-view-native-${name}.ods`), context);
    expect(await xlsxView(native)).toMatchObject(expected);
    expect(cells(native)).toEqual(cells(source));
  }
);

it("matches views by sheet name and merges edits into retained settings", async () => {
  const native = await readOdf(fixture("ods-view-native-both.ods"), context);
  const source = await readXlsx(fixture("ods-view-row.xlsx"), context);
  const book: Workbook = { ...native, sheets: [
    { ...source.sheets[0]!, id: "other", name: "Other & 東京", view: { zoom: 1.25, gnumeric: { HideGrid: "0" } } },
    { ...native.sheets[0]!, view: { ...native.sheets[0]!.view, zoom: 0.9, gnumeric: { HideGrid: "0" } },
      unsupportedRecords: native.sheets[0]!.unsupportedRecords?.filter(record => record.kind !== "SheetLayout") ?? [] }
  ] };
  const bytes = await createOdfWriter("extended")(book, [], context);
  const root = await part(bytes, "settings.xml");
  const gnm = root.children[0]!.children.find(node => node.attributes.some(a => a.value === "gnm:settings"))!;
  expect(gnm.children.find(node => node.attributes.some(a => a.value === "gnm:geometry-width"))?.text).toBe("0");
  const viewSet = root.children[0]!.children.find(node => node.attributes.some(a => a.value === "ooo:view-settings"))!;
  const tables = viewSet.children[0]!.children[0]!.children.find(node => node.attributes.some(a => a.value === "Tables"))!;
  const generated = tables.children.find(node => node.attributes.some(a => a.value === "Generated"))!;
  expect(generated.children.find(node => node.attributes.some(a => a.value === "CursorPositionX"))?.text).toBe("1");
  const reopened = await readOdf(bytes, context);
  expect(reopened.sheets.map(sheet => sheet.name)).toEqual(["Other & 東京", "Generated"]);
  expect(await xlsxView(reopened, 1)).toMatchObject({ view: { zoomScale: "125", showGridLines: "1" }, pane: { ySplit: "2", xSplit: "0" } });
  const second = await xlsxView(reopened, 2);
  expect(second.view).toMatchObject({ zoomScale: "90", showGridLines: "1" });
  expect(second.pane).toEqual({});
});

it("uses view defaults with namespace aliases and retains pixel splits and extension settings", async () => {
  const bytes = createStoredZipArchive(Object.fromEntries(Object.entries({
    "content.xml": `<o:document-content xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:t="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
      <o:body><o:spreadsheet><t:table t:name="Data"/></o:spreadsheet></o:body></o:document-content>`,
    "settings.xml": `<o:document-settings xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:c="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><o:settings>
      <c:config-item-set c:name="ooo:view-settings"><c:config-item-map-indexed c:name="Views"><c:config-item-map-entry>
        <c:config-item c:name="ZoomValue" c:type="int">120</c:config-item>
        <c:config-item c:name="ShowGrid" c:type="boolean">false</c:config-item>
        <c:config-item-map-named c:name="Tables"><c:config-item-map-entry c:name="Data">
          <c:config-item c:name="HorizontalSplitMode" c:type="short">1</c:config-item>
          <c:config-item c:name="HorizontalSplitPosition" c:type="int">240</c:config-item>
          <c:config-item c:name="PositionLeft" c:type="int">3</c:config-item>
          <c:config-item c:name="PositionRight" c:type="int">7</c:config-item>
        </c:config-item-map-entry></c:config-item-map-named>
      </c:config-item-map-entry></c:config-item-map-indexed></c:config-item-set>
      <c:config-item-set c:name="extension:settings"><c:config-item c:name="custom" c:type="string">keep &amp; 東京</c:config-item></c:config-item-set>
      </o:settings></o:document-settings>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const book = await readOdf(bytes, context);
  expect(book.sheets[0]!.view).toMatchObject({ zoom: 1.2, gnumeric: { HideGrid: "1" } });
  expect(book.sheets[0]!.unsupportedRecords?.some(record => record.kind === "SheetLayout")).toBe(false);
  const output = await part(await createOdfWriter("extended")(book, [], context), "settings.xml");
  const settings = output.children[0]!;
  const extension = settings.children.find(node => node.attributes.some(a => a.value === "extension:settings"));
  expect(extension?.children[0]?.text).toBe("keep & 東京");
  const tables = settings.children.find(node => node.attributes.some(a => a.value === "ooo:view-settings"))!
    .children[0]!.children[0]!.children.find(node => node.attributes.some(a => a.value === "Tables"))!;
  expect(Object.fromEntries(tables.children[0]!.children.map(node => [node.attributes.find(a => a.localName === "name")!.value, node.text])))
    .toMatchObject({ HorizontalSplitMode: "1", HorizontalSplitPosition: "240", PositionLeft: "3", PositionRight: "7" });
});
