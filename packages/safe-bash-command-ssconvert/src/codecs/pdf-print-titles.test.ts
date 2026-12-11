import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {readFile} from "node:fs/promises";
import {expect, it} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import {createSsconvertCommand} from "../command.js";
import {defaultSsconvertLimits} from "../engine.js";
import type {CapabilityContext} from "../contracts.js";
import {createXlsxWriter, readXlsx} from "./xlsx.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";

const context: CapabilityContext = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits,
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};

it.each(["print-breaks", "print-columns"])("paints %s titles through XLSX roundtrip and the PDF command", async fixture => {
  const input = await readFile(new URL(`../fixtures/pdf-print-titles/${fixture}.xlsx`, import.meta.url));
  const book = await readXlsx(input, context);
  const roundtrip = await createXlsxWriter("2008")(book, [], context);
  const reopened = await readXlsx(roundtrip, context);
  for (const name of book.names!) expect(reopened.names).toContainEqual(name);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", roundtrip);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand().execute({command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["-T", "Gnumeric_pdf:pdf_assistant", "input.xlsx", "output.pdf"]),
      signal: context.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {errors.push(new TextDecoder().decode(bytes));}},
      registerCleanup(cleanup) {cleanups.push(cleanup);}});
    expect(result.exitCode, errors.join("")).toBe(0);
    const {pdf, runs} = await pdfText(await readFuseFile(fs, "/output.pdf"));
    expect(pdf.getPageCount()).toBe(2);
    for (const page of [1, 2]) {
      const texts = runs.filter(run => run.page === page).map(run => run.text);
      if (fixture === "print-breaks") {
        expect(texts).toEqual(["Orders report", `Page ${page} of 2`, "Order ID", "Units", "Price",
          ...Array.from({length: 15}, (_, index) => index + 1 + (page - 1) * 15)
            .flatMap(order => [`Order-${String(order).padStart(2, "0")}`, String(order), String(order * 10)])]);
      } else {
        expect(texts).toEqual(page === 1
          ? ["Row ID", "A", "B", "C", "Record1", "1", "2", "3"]
          : ["Row ID", "Record1", "D", "E", "F", "G", "4", "5", "6", "7"]);
      }
    }
  } finally {for (const cleanup of cleanups.reverse()) await cleanup();}
});

it.each([false, true])("repeats both axes outside an offset print area with quoted local names (qualified=%s)", async qualified => {
  const input = await readFile(new URL("../fixtures/pdf-print-titles/print-columns.xlsx", import.meta.url));
  const original = await readXlsx(input, context), source = original.sheets[0]!;
  const name = "Print's titles", prefix = qualified ? "'Print\\'s titles'!" : "";
  const sheet = {...source, name, cells: Array.from({length: 4}, (_, row) =>
    Array.from({length: 8}, (_, column) => ({row, column, value: {kind: "string" as const, value: `${row}:${column}`}}))).flat()};
  const book = {...original, sheets: [{...source, id: "other", name: "Other", visibility: "hidden" as const}, sheet], names: [
    {name: "_xlnm.Print_Titles", sheet: "other", expression: "Other!$2:$2"},
    {name: "Print_Titles", sheet: sheet.id, expression: "$2:$2"},
    {name: "_xlnm.Print_Titles", sheet: sheet.id, expression: `(${prefix}$1:$1,${prefix}$A:$A)`},
    {name: "Print_Area", sheet: sheet.id, expression: `${prefix}$C$3:$H$4`}
  ]};
  const before = structuredClone(book);
  const {pdf, runs} = await pdfText(await writePdf(book, ["scale=80"], context));
  expect(book).toEqual(before);
  expect(pdf.getPageCount()).toBe(2);
  for (const page of [1, 2]) {
    const columns = page === 1 ? [0, 2, 3] : [0, 4, 5, 6, 7];
    expect(runs.filter(run => run.page === page).map(run => run.text).sort())
      .toEqual([0, 2, 3].flatMap(row => columns.map(column => `${row}:${column}`)).sort());
    const corner = runs.find(run => run.page === page && run.text === "0:0")!;
    const title = runs.find(run => run.page === page && run.text === `0:${columns[1]}`)!;
    const body = runs.find(run => run.page === page && run.text === `2:${columns[1]}`)!;
    expect(title.glyphs[0]!.x - corner.glyphs[0]!.x).toBeCloseTo(source.columns![0]!.sizePoints!);
    expect(title.glyphs[0]!.y - body.glyphs[0]!.y).toBeCloseTo(15);
  }
});

it.each(["rows", "columns"])("reserves title space at automatic %s page breaks", async axis => {
  const input = await readFile(new URL("../fixtures/pdf-print-titles/print-columns.xlsx", import.meta.url));
  const original = await readXlsx(input, context), source = original.sheets[0]!;
  const sheet = {...source, unsupportedRecords: [{source: "gnumeric", disposition: "retained" as const, kind: "PrintInformation", data: {
    name: "PrintInformation", namespace: "http://www.gnumeric.org/v10.dtd", text: "", attributes: [],
    children: ["Header", "Footer"].map(name => ({name, namespace: "http://www.gnumeric.org/v10.dtd", text: "", children: [],
      attributes: [{name: "Middle", namespace: "", value: ""}]}))}}],
    rows: [{index: 0, repetitions: 6, sizePoints: axis === "rows" ? 170 : 20}],
    columns: [{index: 0, repetitions: 6, sizePoints: axis === "columns" ? 140 : 80}],
    cells: Array.from({length: 6}, (_, index) => ({row: axis === "rows" ? index : 0,
      column: axis === "columns" ? index : 0, value: {kind: "string" as const, value: `Cell${index}`}}))};
  const book = {...original, sheets: [sheet], names: [{name: "_xlnm.Print_Titles", sheet: sheet.id,
    expression: axis === "rows" ? "$1:$1" : "$A:$A"}]};
  const {pdf, runs} = await pdfText(await writePdf(book, [], context));
  expect(pdf.getPageCount()).toBe(3);
  expect([1, 2, 3].map(page => runs.filter(run => run.page === page && run.text.startsWith("Cell")).map(run => run.text)))
    .toEqual([["Cell0", "Cell1", "Cell2"], ["Cell0", "Cell3", "Cell4"], ["Cell0", "Cell5"]]);
});
