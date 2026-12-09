import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf } from "./odf.js";
import { createXlsxWriter } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const zip = createZipCodec();
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
async function convert(bytes: Uint8Array) {
  const warnings: string[] = [];
  const ctx = { ...context, diagnostic: async (d: { message: string }) => { warnings.push(d.message); } };
  const book = await readOdf(bytes, ctx);
  const output = await createXlsxWriter("2006")(book, [], ctx);
  const archive = await zip.readZipArchive(output, limits, context.signal);
  const parts = new Map<string, XmlElement>();
  for (const entry of archive.entries.filter(e => ["xl/styles.xml", "xl/worksheets/sheet1.xml"].includes(e.name))) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) chunks.push(chunk);
    parts.set(entry.name, parseXml(Buffer.concat(chunks).toString()));
  }
  return { book, warnings, sheet: parts.get("xl/worksheets/sheet1.xml")!, styles: parts.get("xl/styles.xml")! };
}
async function fixture(value: string | readonly string[] = "=1", base = "'Quoted Sheet'.F4", feature = "condition") {
  const content = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0">
    <office:automatic-styles><style:style style:name="Result" style:family="table-cell"><style:text-properties fo:font-weight="bold" fo:font-style="italic" style:text-underline-style="solid"/></style:style></office:automatic-styles>
    <office:body><office:spreadsheet><table:table table:name="Quoted Sheet">
    <table:table-row table:number-rows-repeated="3"/><table:table-row><table:table-cell table:number-columns-repeated="5"/><table:table-cell office:value-type="float" office:value="1"/></table:table-row>
    <table:table-row table:number-rows-repeated="5"/><table:table-row><table:table-cell table:number-columns-repeated="5"/><table:table-cell office:value-type="float" office:value="1"/></table:table-row>
    <calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="'Quoted Sheet'.F4:'Quoted Sheet'.F4 'Quoted Sheet'.F10:'Quoted Sheet'.F10">
    ${(typeof value === "string" ? [value] : value).map(v => `<calcext:${feature} calcext:value="${v}" calcext:apply-style-name="Result" calcext:base-cell-address="${base}"/>`).join("")}
    </calcext:conditional-format></calcext:conditional-formats></table:table></office:spreadsheet></office:body></office:document-content>`;
  const entry = await zip.makeZipEntry("content.xml", new TextEncoder().encode(content),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, context.signal);
  return zip.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, context.signal);
}
function rules(sheet: XmlElement) {
  return sheet.children.filter(n => n.localName === "conditionalFormatting").flatMap(n =>
    (attr(n, "sqref") ?? "").split(" ").map(range => ({ range, rules: n.children })));
}
// LibreOffice core sc/qa/unit/data/ods/conditionalformat_rangelist.ods
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
it("exports the original disjoint conditional ranges even when both cells are blank", async () => {
  const result = await convert(await readFile(new URL("../fixtures/ods/conditionalformat_rangelist.ods", import.meta.url)));
  expect(result.book.sheets[0]!.cells.every(c => c.value.kind === "blank")).toBe(true);
  expect(rules(result.sheet).map(r => r.range)).toEqual(["F4", "F10"]);
  for (const { rules: [rule] } of rules(result.sheet)) {
    expect(attr(rule!, "type")).toBe("cellIs");
    expect(attr(rule!, "operator")).toBe("equal");
    expect(rule!.children[0]!.text).toBe("1");
    expect(attr(rule!, "dxfId")).toBeDefined();
  }
});
it("preserves the populated control's bold, italic and underline as differential formatting", async () => {
  const result = await convert(await fixture());
  expect(rules(result.sheet).map(r => r.range)).toEqual(["F4", "F10"]);
  const dxfs = result.styles.children.find(n => n.localName === "dxfs")!.children;
  for (const { rules: [rule] } of rules(result.sheet)) {
    const font = dxfs[Number(attr(rule!, "dxfId"))]!.children.find(n => n.localName === "font")!;
    expect(font.children.find(n => n.localName === "b")).toBeDefined();
    expect(font.children.find(n => n.localName === "i")).toBeDefined();
    expect(attr(font.children.find(n => n.localName === "u")!, "val")).toBe("single");
  }
  expect(result.warnings.some(w => w.includes("Font.Underline"))).toBe(false);
});
it("relocates relative references from the explicit base to each disjoint range", async () => {
  const result = await convert(await fixture("=[.G2]+[.$H$1]", "'Quoted Sheet'.F2"));
  expect(rules(result.sheet).map(r => r.rules[0]!.children[0]!.text)).toEqual(["G4+$H$1", "G10+$H$1"]);
});
it.each(["condition", "color-scale"])("reports unsupported conditional feature %s", async feature => {
  const result = await convert(await fixture("unsupported(1)", "'Quoted Sheet'.F4", feature));
  expect(rules(result.sheet)).toEqual([]);
  expect(result.warnings.some(w => w.includes("conditional"))).toBe(true);
});

it("preserves first-match priority for multiple rules on each range", async () => {
  const result = await convert(await fixture(["=1", "!=2"]));
  expect(rules(result.sheet).map(r => r.rules.map(rule => attr(rule, "operator"))))
    .toEqual([["equal", "notEqual"], ["equal", "notEqual"]]);
  expect(rules(result.sheet).flatMap(r => r.rules.map(rule => attr(rule, "priority"))))
    .toEqual(["1", "2", "3", "4"]);
});
it.each(["is-true-formula", "formula-is"])("imports %s conditions through caller-backed streamed storage", async spelling => {
  const input = await fixture(`${spelling}(COUNTIF([.$F$4:.$F$10];[.F2])&gt;1)`, "'Quoted Sheet'.F2");
  const expected = await readOdf(input, context);
  const engine = createEngine({ workingFiles: { fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384 },
    codecs: [{ id: "ods", description: "ODS", extensions: [], async readSource(input, ctx) {
      const source = await readOdf(input, ctx, true);
      if (!source || !("metadata" in source)) throw new Error("Expected streamed ODS source");
      return source.metadata;
    } }] });
  try {
    const actual = await engine.readWorkbook({ kind: "range", source: { size: input.length,
      async read(position, length) { return input.subarray(position, position + Math.min(length, 257)); } } }, { importType: "ods" }, context);
    expect(actual.sheets[0]!.unsupportedRecords).toEqual(expected.sheets[0]!.unsupportedRecords);
  } finally { await engine.dispose(); }
  const exported = await convert(input);
  expect(exported.warnings.some(w => w.includes("cannot translate"))).toBe(false);
  expect(rules(exported.sheet).map(r => r.rules[0]!.children[0]!.text)).toEqual(["COUNTIF($F$4:$F$10,F4)>1", "COUNTIF($F$4:$F$10,F10)>1"]);
  expect(rules(exported.sheet).map(r => attr(r.rules[0]!, "type"))).toEqual(["expression", "expression"]);
});
