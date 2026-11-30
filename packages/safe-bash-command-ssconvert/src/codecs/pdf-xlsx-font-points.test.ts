import {readFile} from "node:fs/promises";
import {expect, it} from "vitest";
import fontkit from "@pdf-lib/fontkit";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import {createEngine, defaultSsconvertLimits} from "../engine.js";
import type {CapabilityContext} from "../contracts.js";
import {readXlsx} from "./xlsx.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";

const context: CapabilityContext = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits,
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};
const fixture = new URL("../fixtures/xlsx-font-points/FormatKM.xlsx", import.meta.url);

it.each([{options: []}, {options: ["fit-width=1"]}, {options: ["scale=50"]}])("keeps XLSX point sizes before page transforms ($options)", async ({options}) => {
  const input = await readFile(fixture), chunks: Uint8Array[] = [];
  const result = await createEngine().convert({
    input: {kind: "stream", source: [input], filename: "FormatKM.xlsx"},
    destination: {kind: "stream", sink: {async write(bytes) {chunks.push(bytes);}}},
    exportType: "Gnumeric_pdf:pdf_assistant", exportOptions: options
  }, {signal: context.signal});
  expect(result.exitCode).toBe(0);
  const {runs} = await pdfText(Buffer.concat(chunks));
  const cells = runs.filter(run => run.size !== 10); // default page headers are 10pt
  expect(cells.length).toBeGreaterThan(40);
  expect(new Set(cells.map(run => run.size))).toEqual(new Set([11]));
});

it("measures XLSX advances, wrapping, indentation and baselines at the painted size without sheet views", async () => {
  const original = await readXlsx(await readFile(fixture), context), sheet = original.sheets[0]!;
  const source = sheet.cells[0]!;
  const canonical = source.style!.gnumeric as {attributes: {name: string; value: string}[]};
  const style = {...source.style, gnumeric: {...canonical, attributes: canonical.attributes.map(attribute =>
    attribute.name === "HAlign" ? {...attribute, value: "GNM_HALIGN_LEFT"} : attribute.name === "VAlign" ? {...attribute, value: "GNM_VALIGN_TOP"} : attribute)}};
  const cells = [
    {row: 0, column: 0, value: {kind: "string" as const, value: "MMMM"}, style},
    {row: 1, column: 0, value: {kind: "string" as const, value: "MM MM"}, style: {...style, gnumeric: {...style.gnumeric, attributes: [...style.gnumeric.attributes.filter(a => a.name !== "WrapText"), {name: "WrapText", namespace: "", value: "1"}]}}},
    {row: 2, column: 0, value: {kind: "string" as const, value: "MMMM"}, style: {...style, gnumeric: {...style.gnumeric, attributes: [...style.gnumeric.attributes.filter(a => a.name !== "Indent"), {name: "Indent", namespace: "", value: "1"}]}}}
  ];
  const book = {...original, sheets: [{...sheet, view: {defaultRowHeight: 40}, columns: [{index: 0, sizePoints: 32}], rows: [], cells}]};
  const before = structuredClone(book);
  const {pdf, runs} = await pdfText(await writePdf(book, [], context));
  const text = runs.filter(run => run.size !== 10);
  expect(text.map(run => run.text)).toEqual(["MMMM", "MM", "MM", "MMMM"]);
  expect(text.map(run => run.size)).toEqual([11, 11, 11, 11]);
  const metrics = fontkit.create(suppliedDefaultFont().bytes);
  expect(text[0]!.glyphs[0]!.x).toBeCloseTo(0.7 * 72 + 2.5 + 3 * 0.75, 8);
  expect(text[0]!.glyphs[0]!.y).toBeCloseTo(pdf.getPage(0).getHeight() - 0.75 * 72 - 0.75 - metrics.ascent * 11 / metrics.unitsPerEm, 8);
  const advance = Math.round(metrics.layout("M").positions[0]!.xAdvance * 11 / metrics.unitsPerEm / 0.75) * 0.75;
  expect(text[0]!.glyphs[1]!.x - text[0]!.glyphs[0]!.x).toBeCloseTo(advance, 8);
  expect(text[1]!.glyphs[0]!.y - text[2]!.glyphs[0]!.y).toBeCloseTo((metrics.ascent - metrics.descent) * 11 / metrics.unitsPerEm, 8);
  const indent = Math.round(metrics.layout("0").positions[0]!.xAdvance * 11 / metrics.unitsPerEm / 0.75) * 0.75;
  expect(text[3]!.glyphs[0]!.x - text[0]!.glyphs[0]!.x).toBeCloseTo(indent, 8);
  expect(book).toEqual(before);
});
