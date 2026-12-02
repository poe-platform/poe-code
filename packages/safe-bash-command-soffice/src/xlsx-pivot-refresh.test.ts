import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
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
function serialize(node: XmlElement, value: number, refresh: boolean, rewrite: boolean): string {
  const attributes = node.attributes.filter(a => !(rewrite && node.localName === "autoFilter" && a.localName === "uid"));
  const extra = node.localName === "pivotCacheDefinition" && refresh ? ' refreshOnLoad="1"' : "";
  const changed = node.localName === "c" && node.attributes.some(a => a.name === "r" && a.value === "B2");
  return `<${node.name}${attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}${extra}>${changed ? `<v>${value}</v>` : node.content.map(c => c.kind === "element" ? serialize(c, value, refresh, rewrite) : escape(c.text)).join("")}</${node.name}>`;
}
function input(value: number, refresh: boolean, rewrite = false): Uint8Array {
  const entries = readZipArchiveEntries(original);
  for (const path of ["xl/worksheets/sheet2.xml", "xl/pivotCache/pivotCacheDefinition1.xml"])
    entries.set(path, new TextEncoder().encode(serialize(parseXml(decode(entries.get(path)!)), value, refresh, rewrite)));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(source: Uint8Array, format: string, route: string) {
  const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
  const files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
  await fs.writeFile("/input.xlsx", source); await fs.mkdir("/out");
  let stderr = "";
  const io = { filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += decode(bytes); } } };
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, io)
    : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: io.stdout, stderr: io.stderr });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(files.get("/input.xlsx"), source); assert.deepEqual(await fs.readFile("/input.xlsx"), source);
  return route === "sync" || route === "bytes" ? files.get(`/out/input.${format}`)! : fs.readFile(`/out/input.${format}`);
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

it("preserves editable pivot definitions and caches when rewriting XLSX", async () => {
  const source = input(80, true, true), before = readZipArchiveEntries(source);
  const output = await convert(source, "xlsx", "bytes"), after = readZipArchiveEntries(output);
  const structure = (node: XmlElement): unknown => ({ name: node.localName, text: node.text,
    attributes: Object.fromEntries(node.attributes.filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/").map(a => [a.name, a.value])),
    children: node.children.map(structure) });
  const part = (entries: Map<string, Uint8Array>, kind: string) => [...entries].filter(([name]) => name.endsWith(".xml"))
    .map(([, bytes]) => parseXml(decode(bytes))).find(node => node.localName === kind)!;
  for (const kind of ["pivotTableDefinition", "pivotCacheDefinition", "pivotCacheRecords"])
    assert.deepEqual(structure(part(after, kind)), structure(part(before, kind)), kind);
  const csv = decode(await convert(output, "csv", "bytes")).trimEnd().split("\n").map(row => row.split(","));
  assert.equal(csv[13]?.[6], "98"); assert.equal(csv[26]?.[6], "26");
});

for (const route of ["bytes", "file"]) it(`refreshes pivots with the CSV all-sheets selector (${route})`, async () => {
  const source = input(80, false), files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
  await fs.writeFile("/input.xlsx", source);
  const args = ["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1", "/input.xlsx"];
  let stderr = "";
  const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
    filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const read = async (name: string) => decode(route === "bytes" ? files.get(name)! : await fs.readFile(name)).trimEnd().split("\n").map(row => row.split(","));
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
