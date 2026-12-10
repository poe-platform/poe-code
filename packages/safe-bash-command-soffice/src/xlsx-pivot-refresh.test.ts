import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import { refreshXlsxPivotValues } from "./xlsx-pivot-values.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xlsx/pivot-table/PivotTableFormatsGrandTotal.xlsx,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, SHA256
// 3c5efcd383bacbc80478feb8778b4534d9421ae034fe8f0b72af310b886be2e3.
const original = new Uint8Array(readFileSync(new URL("./fixtures/pivot-grand-totals.xlsx", import.meta.url)));
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function serialize(node: XmlElement, value: number, refresh: boolean, rewrite: boolean, address = "B2", edit?: { node: XmlElement; name: string; value: string }): string {
  const attributes = node.attributes.filter(a => !(rewrite && node.localName === "autoFilter" && a.localName === "uid") && !(node === edit?.node && a.localName === edit.name));
  const extra = node === edit?.node ? ` ${edit.name}="${escape(edit.value)}"` : node.localName === "pivotCacheDefinition" && refresh ? ' refreshOnLoad="1"' : "";
  const changed = node.localName === "c" && node.attributes.some(a => a.name === "r" && a.value === address);
  return `<${node.name}${attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}${extra}>${changed ? `<v>${value}</v>` : node.content.map(c => c.kind === "element" ? serialize(c, value, refresh, rewrite, address, edit) : escape(c.text)).join("")}</${node.name}>`;
}
function input(value: number, refresh: boolean, rewrite = false, address = "B2", sortType?: string): Uint8Array {
  const entries = readZipArchiveEntries(original);
  for (const path of ["xl/worksheets/sheet2.xml", "xl/pivotCache/pivotCacheDefinition1.xml"])
    entries.set(path, new TextEncoder().encode(serialize(parseXml(decode(entries.get(path)!)), value, refresh, rewrite, address)));
  if (sortType) {
    const path = "xl/pivotTables/pivotTable1.xml", pivot = parseXml(decode(entries.get(path)!));
    const field = pivot.children.find(node => node.localName === "pivotFields")!.children[0]!;
    entries.set(path, new TextEncoder().encode(serialize(pivot, value, false, false, address, { node: field, name: "sortType", value: sortType })));
  }
  return createStoredZipArchive(Object.fromEntries(entries));
}
const structure = (node: XmlElement): unknown => ({ name: node.localName, text: node.text,
  attributes: Object.fromEntries(node.attributes.filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/").map(a => [a.name, a.value])),
  children: node.children.map(structure) });
const part = (entries: Map<string, Uint8Array>, kind: string) => [...entries].filter(([name]) => name.endsWith(".xml"))
  .map(([, bytes]) => parseXml(decode(bytes))).find(node => node.localName === kind)!;

async function convert(source: Uint8Array, format: string, route: string) {
  const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
  const files = new Map([["/input.xlsx", source]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", source); await mkdirFusePath(fs, "/out");
  let stderr = "";
  const io = { filesystem:fs, stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += decode(bytes); } } };
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, io)
    : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: io.stdout, stderr: io.stderr });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(files.get("/input.xlsx"), source); assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), source);
  return route === "sync" || route === "bytes" ? files.get(`/out/input.${format}`)! : readFuseFile(fs, `/out/input.${format}`);
}
for (const [value, refresh] of [[80, false], [80, true], [8, true]] as const)
  for (const format of ["csv", "html", "pdf"]) it(`refreshes only live XLSX pivot values (${format}, B2=${value}, refresh=${refresh})`, async () => {
    let expected: Uint8Array | undefined;
    for (const route of format === "pdf" ? ["bytes", "file", "command"] : ["sync", "bytes", "file", "command"]) {
      const output = await convert(input(value, refresh), format, route);
      const total = value + 18;
      if (format === "csv") {
        const rows = decode(output).trimEnd().split("\n").map(row => row.split(","));
        for (const [row, column, expected] of [[7, 4, value], [7, 7, value], [11, 4, value + 1], [11, 7, value + 9], [14, 4, value + 7], [14, 7, total], [27, 7, 26]])
          assert.equal(rows[row! - 1]?.[column! - 1], String(expected), `${route}: row ${row}, column ${column}`);
      } else if (format === "html") {
        const tables: string[][][] = [];
        let rows: string[][] = [], row: string[] = [];
        const content = (node: DefaultTreeAdapterMap["node"]): string => "value" in node ? node.value
          : "childNodes" in node ? node.childNodes.map(content).join("") : "";
        const visit = (node: DefaultTreeAdapterMap["node"]) => {
          if ("tagName" in node) {
            if (node.tagName === "table") { rows = []; tables.push(rows); }
            if (node.tagName === "tr") { row = []; rows.push(row); }
            if (node.tagName === "td") row.push(content(node));
          }
          if ("childNodes" in node) node.childNodes.forEach(visit);
        };
        visit(parse(decode(output)));
        assert.equal(tables[0]?.[13]?.[6], String(total), `${route}: live grand total`);
        assert.equal(tables[0]?.[26]?.[6], "26", `${route}: static grand total`);
        assert.equal(tables[1]?.[1]?.[1], String(value), `${route}: edited source`);
      } else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 2);
        const text = (page: number) => pdf.getPage(page).extractText();
        assert.ok(text(0).includes(String(total)), `${route}: live grand total`);
        assert.ok(text(0).includes("26"), `${route}: static grand total`);
        assert.ok(text(1).includes(String(value)), `${route}: edited source`);
      }
      if (expected) assert.deepEqual(output, expected);
      expected = output;
    }
  });

for (const [address, value] of [["B2", 80], ["A2", 99]] as const) it(`preserves editable pivot definitions and caches when rewriting XLSX (${address})`, async () => {
  const source = input(value, true, true, address), before = readZipArchiveEntries(source);
  const output = await convert(source, "xlsx", "bytes"), after = readZipArchiveEntries(output);
  for (const kind of ["pivotTableDefinition", "pivotCacheDefinition", "pivotCacheRecords"])
    assert.deepEqual(structure(part(after, kind)), structure(part(before, kind)), kind);
  const csv = decode(await convert(output, "csv", "bytes")).trimEnd().split("\n").map(row => row.split(","));
  assert.equal(csv[13]?.[6], address === "B2" ? "98" : "26"); assert.equal(csv[26]?.[6], "26");
  if (address === "A2") { assert.equal(csv[9]?.[2], "99"); assert.equal(csv[9]?.[3], "8"); }
});

for (const route of ["bytes", "file"]) it(`refreshes pivots with the CSV all-sheets selector (${route})`, async () => {
  const source = input(80, false), files = new Map([["/input.xlsx", source]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", source);
  const args = ["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1", "/input.xlsx"];
  let stderr = "";
  const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
    filesystem:fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const read = async (name: string) => decode(route === "bytes" ? files.get(name)! : await readFuseFile(fs, name)).trimEnd().split("\n").map(row => row.split(","));
  const report = await read("/input-Sheet2.csv"), data = await read("/input-Sheet1.csv");
  assert.equal(report[13]?.[6], "98"); assert.equal(report[26]?.[6], "26"); assert.equal(data[1]?.[1], "80");
});


it("bounds pivot refresh work and honors cancellation without mutating the workbook", async () => {
  const controller = new AbortController();
  const context = { signal: controller.signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
  const book = await xlsxFormat.services.find(service => service.read)!.read!(input(80, false), context);
  const before = structuredClone(book);
  const limited = refreshXlsxPivotValues(book, { ...context, limits: { ...context.limits, workbookWork: 10 } });
  assert.throws(() => { while (!limited.next().done) { /* exhaust bounded work */ } }, /pivot refresh work limit/);
  const cancelled = refreshXlsxPivotValues(book, context);
  assert.equal(cancelled.next().done, false);
  controller.abort(new Error("stop pivot refresh"));
  assert.throws(() => cancelled.next(), /stop pivot refresh/);
  assert.deepEqual(book, before);
});

for (const format of ["csv", "html", "pdf"]) it(`refreshes source categories and their detail amounts (${format})`, async () => {
  const source = input(99, false, false, "A2");
  let expected: Uint8Array | undefined;
  for (const route of format === "pdf" ? ["bytes", "file", "command"] : ["sync", "bytes", "file", "command"]) {
    const output = await convert(source, format, route);
    if (format === "csv") {
      const rows = decode(output).trimEnd().split("\n").map(row => row.split(","));
      assert.deepEqual(rows.slice(6, 10).map(row => row[2]), ["2", "6", "7", "99"]);
      assert.deepEqual(rows.slice(6, 10).map(row => row[3]), ["1", "", "", "8"]);
      assert.equal(rows[9]?.[6], "8");
      assert.equal(rows[10]?.[3], "9");
      assert.equal(rows[13]?.[6], "26");
      const control = decode(await convert(original, "csv", route)).trimEnd().split("\n");
      assert.deepEqual(decode(output).trimEnd().split("\n").slice(15), control.slice(15));
    } else if (format === "html") {
      const content = (node: DefaultTreeAdapterMap["node"]): string => "value" in node ? node.value
        : "childNodes" in node ? node.childNodes.map(content).join("|") : "";
      assert.ok(content(parse(decode(output))).includes("99|8|||8"));
    } else {
      assert.ok(PdfDocument.load(output).getPage(0).extractText().includes("99"));
    }
    if (expected) assert.deepEqual(output, expected);
    expected = output;
  }
});

it("refuses member growth without overwriting the destination", () => {
  const source = input(99, false, false, "C2"), sentinel = new TextEncoder().encode("existing output");
  const files = new Map([["/input.xlsx", source], ["/out/input.csv", sentinel]]);
  const result = runSofficeCliSync(["--convert-to", "csv", "--outdir", "/out", "/input.xlsx"], files);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("compatible saved layout"));
  assert.deepEqual(files.get("/out/input.csv"), sentinel);
  assert.deepEqual(files.get("/input.xlsx"), source);
});

it("refreshes column members and their amounts together", async () => {
  const rows = decode(await convert(input(2, false, false, "C7"), "csv", "bytes")).split("\n").map(row => row.split(","));
  assert.deepEqual(rows[3]?.slice(3, 7), ["1", "3", "2", "Grand Total"]);
  assert.deepEqual(rows[8]?.slice(3, 7), ["", "", "3", "3"]);
  assert.deepEqual(rows[13]?.slice(3, 7), ["15", "8", "3", "26"]);
  assert.deepEqual(rows[16]?.slice(3, 7), ["1", "3", "4", "Grand Total"]);
});

it("refreshes outer member labels and subtotal labels together", async () => {
  const rows = decode(await convert(input(99, false, false, "D5"), "csv", "bytes")).split("\n").map(row => row.split(","));
  assert.equal(rows[11]?.[1], "99");
  assert.equal(rows[12]?.[1], "99 Total");
  assert.equal(rows[12]?.[6], "3");
  assert.equal(rows[13]?.[6], "26");
});

for (const sortType of [undefined, "manual", "ascending", "descending"]) it(`refreshes row members with ${sortType ?? "default"} ordering`, async () => {
  const source = input(-1, false, false, "A2", sortType);
  for (const route of ["sync", "bytes", "file", "command"]) {
    const rows = decode(await convert(source, "csv", route)).trimEnd().split("\n").map(row => row.split(","));
    const labels = sortType === "ascending" ? ["-1", "2", "6", "7"]
      : sortType === "descending" ? ["7", "6", "2", "-1"] : ["2", "6", "7", "-1"];
    assert.deepEqual(rows.slice(6, 10).map(row => row[2]), labels);
    assert.deepEqual(rows.slice(6, 10).map(row => row[3]), labels.map(label => label === "-1" ? "8" : label === "2" ? "1" : ""));
    assert.equal(rows[10]?.[3], "9");
    assert.equal(rows[10]?.[6], "17");
    assert.equal(rows[13]?.[6], "26");
    const control = decode(await convert(original, "csv", route)).trimEnd().split("\n").map(row => row.split(","));
    assert.deepEqual(rows.slice(15), control.slice(15));
  }
});

// LibreOffice core (MPL-2.0), same revision as above:
// PivotTableCellFormatsTest_1_DataFieldInRow_RowLabelColor.xlsx,
// SHA256 529714902e90b785bb4110d9f6c10dcb2b640261cd7cf7454ff5942cad643cc3.
const dataRows = new Uint8Array(readFileSync(new URL("./fixtures/pivot-data-rows.xlsx", import.meta.url)));
function multiInput(address: string, value: number, refresh = false) {
  const entries = readZipArchiveEntries(dataRows);
  for (const path of ["xl/worksheets/sheet1.xml", "xl/pivotCache/pivotCacheDefinition1.xml"])
    entries.set(path, new TextEncoder().encode(serialize(parseXml(decode(entries.get(path)!)), value, refresh, false, address)));
  return createStoredZipArchive(Object.fromEntries(entries));
}
for (const [address, value, refresh] of [["C2", 30, false], ["C2", 30, true], ["C2", 3, true], ["A3", 1, false]] as const)
  it(`refreshes measures on rows (${address}=${value}, refresh=${refresh})`, async () => {
    for (const route of ["sync", "bytes", "file", "command"]) {
      const rows = decode(await convert(multiInput(address, value, refresh), "csv", route)).trimEnd().split("\n").map(row => row.split(","));
      assert.deepEqual(rows[4]?.slice(7, 11), address === "A3" ? ["1", "3", "4", ""] : ["1", "2", "3", "4"]);
      assert.deepEqual(rows[5]?.slice(7, 11), address === "A3" ? ["6", "4", "5", ""] : [String(value), "3", "4", "5"]);
      assert.deepEqual(rows[6]?.slice(7, 11), address === "A3" ? ["9", "6", "10", ""] : ["7", "2", "6", "10"]);
      assert.deepEqual(rows[10]?.slice(7, 11), ["3", "3", "4", "5"]);
      assert.deepEqual(rows[11]?.slice(7, 11), ["7", "2", "6", "10"]);
      assert.equal(rows[1]?.[2], address === "C2" ? String(value) : "3");
    }
  });

for (const format of ["html", "pdf"]) it(`exports refreshed row measures to ${format}`, async () => {
  for (const [address, value] of [["C2", 30], ["A3", 1]] as const) {
    let expected: Uint8Array | undefined;
    for (const route of format === "pdf" ? ["bytes", "file", "command"] : ["sync", "bytes", "file", "command"]) {
      const output = await convert(multiInput(address, value), format, route);
      const text = format === "html" ? decode(output) : PdfDocument.load(output).getPage(0).extractText();
      if (address === "C2") assert.ok(text.includes("30"));
      else if (format === "html") assert.ok(text.includes(">9<"));
      else assert.ok(text.includes("9"));
      if (expected) assert.deepEqual(output, expected);
      expected = output;
    }
  }
});

it("preserves row-measure styles, source cells, static cells and editable XLSX parts", async () => {
  const context = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
  const read = xlsxFormat.services.find(service => service.read)!.read!;
  for (const [address, value] of [["C2", 30], ["A3", 1]] as const) {
    const source = multiInput(address, value), book = await read(source, context), before = structuredClone(book);
    const refresh = refreshXlsxPivotValues(book, context);
    let result = refresh.next();
    while (!result.done) result = refresh.next();
    const refreshed = result.value;
    assert.deepEqual(book, before);
    assert.deepEqual(refreshed.unsupportedRecords, book.unsupportedRecords);
    assert.deepEqual(refreshed.sheets[0]!.unsupportedRecords, book.sheets[0]!.unsupportedRecords);
    for (const cell of book.sheets[0]!.cells) {
      const actual = refreshed.sheets[0]!.cells.find(c => c.row === cell.row && c.column === cell.column)!;
      const { value: oldValue, ...oldStyle } = cell, { value: newValue, ...newStyle } = actual;
      assert.deepEqual(newStyle, oldStyle);
      if (cell.row < 4 || cell.row > 6 || cell.column < 7 || cell.column > 10) assert.deepEqual(newValue, oldValue);
    }
    const output = await convert(source, "xlsx", "bytes");
    for (const kind of ["pivotTableDefinition", "pivotCacheDefinition", "pivotCacheRecords"])
      assert.deepEqual(structure(part(readZipArchiveEntries(output), kind)), structure(part(readZipArchiveEntries(source), kind)), kind);
    const csv = decode(await convert(output, "csv", "bytes")).split("\n").map(row => row.split(","));
    assert.equal(csv[5]?.[7], address === "C2" ? "30" : "6");
    assert.equal(csv[10]?.[7], "3");
  }
});

for (const invalid of ["measure", "subtotal", "layout"]) it(`refuses unsupported row-measure ${invalid} without replacing output`, async () => {
  const entries = readZipArchiveEntries(multiInput("C2", 30));
  const path = "xl/pivotTables/pivotTable1.xml", pivot = parseXml(decode(entries.get(path)!));
  if (invalid !== "layout") {
    const node = pivot.children.find(node => node.localName === (invalid === "measure" ? "rowItems" : "dataFields"))!.children[1]!;
    entries.set(path, new TextEncoder().encode(serialize(pivot, 30, false, false, "C2",
      { node, name: invalid === "measure" ? "i" : "subtotal", value: invalid === "measure" ? "0" : "average" })));
  } else {
    // B has fewer saved members than the column axis references.
    const field = pivot.children.find(node => node.localName === "colFields")!.children[0]!;
    entries.set(path, new TextEncoder().encode(serialize(pivot, 30, false, false, "C2", { node: field, name: "x", value: "1" })));
  }
  const source = createStoredZipArchive(Object.fromEntries(entries));
  for (const format of ["csv", "html", "pdf"]) {
    const sentinel = new TextEncoder().encode("existing output"), files = new Map([["/input.xlsx", source], [`/out/input.${format}`, sentinel]]);
    const result = await runSofficeCli(["--convert-to", format, "--outdir", "/out", "/input.xlsx"], files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("compatible saved layout"), result.stderr);
    assert.deepEqual(files.get(`/out/input.${format}`), sentinel);
    assert.deepEqual(files.get("/input.xlsx"), source);
  }
});
