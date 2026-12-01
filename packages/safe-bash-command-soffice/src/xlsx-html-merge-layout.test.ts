import assert from "node:assert/strict";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Node = DefaultTreeAdapterTypes.Node;
function elements(node: Node, tag: string): DefaultTreeAdapterTypes.Element[] {
  return [...("tagName" in node && node.tagName === tag ? [node] : []),
    ...("childNodes" in node ? node.childNodes.flatMap(child => elements(child, tag)) : [])];
}
function text(node: Node): string {
  return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
}
const encode = (value: string) => new TextEncoder().encode(value);
const cell = (address: string, value: string) => `<c r="${address}" t="inlineStr" s="1"><is><t>${value}</t></is></c>`;
const ranges = [["B1:J1", "B2:D2", "B3:I3", "B5:H5", "B9:F9", "B11:I11"], ["B11:B12", "C11:C12"], ["B4:D4", "B5:C5", "B7:B8", "B9:B10"]];
function workbook(sheets: string[]): Uint8Array {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "xl/workbook.xml": `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((_, i) => `<sheet name="Sheet ${i + 1}" r:id="s${i}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships>${sheets.map((_, i) => `<Relationship Id="s${i}" Target="worksheets/sheet${i}.xml"/>`).join("")}</Relationships>`,
    "xl/styles.xml": '<styleSheet><fonts><font/><font><b/></font></fonts><fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills><cellXfs><xf fontId="0"/><xf fontId="1" fillId="1"/></cellXfs></styleSheet>',
    ...Object.fromEntries(sheets.map((sheet, i) => [`xl/worksheets/sheet${i}.xml`, sheet]))
  }).map(([name, value]) => [name, encode(value)])));
}
async function convert(source: Uint8Array, route: string): Promise<string> {
  const files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
  await fs.writeFile("/input.xlsx", source);
  const args = ["--headless", "--convert-to", "html", "/input.xlsx"];
  let stderr = "";
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.equal("stderr" in result ? result.stderr : stderr, "");
  assert.deepEqual(route === "command" ? await fs.readFile("/input.xlsx") : files.get("/input.xlsx"), source);
  return new TextDecoder().decode(route === "command" ? await fs.readFile("/input.html") : files.get("/input.html"));
}
for (const route of ["sync", "async", "command"]) {
  it(`preserves the twelve merged ranges across three XLSX HTML sheets (${route})`, async () => {
    for (const merged of [true, false]) {
      const source = workbook(ranges.map(refs => `<worksheet><sheetData>${Array.from({ length: 12 }, (_, row) => `<row r="${row + 1}">${refs.map(ref => ref.split(":")[0]!).filter(address => Number(address.slice(1)) === row + 1).map(address => cell(address, `${row + 1}:${address.charCodeAt(0) - 64}`)).join("")}${row === 11 ? cell("K12", "12:11") : ""}</row>`).join("")}</sheetData>${merged ? `<mergeCells>${refs.map(ref => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>` : ""}</worksheet>`));
      const document = parse(await convert(source, route));
      assert.equal(elements(document, "li").length, 3);
      const tables = elements(document, "table");
      assert.equal(tables.length, 3);
      const expected = [
        [["1:2", 9, 1], ["2:2", 3, 1], ["3:2", 8, 1], ["5:2", 7, 1], ["9:2", 5, 1], ["11:2", 8, 1]],
        [["11:2", 1, 2], ["11:3", 1, 2]],
        [["4:2", 3, 1], ["5:2", 2, 1], ["7:2", 1, 2], ["9:2", 1, 2]]
      ];
      let columns = 0, rows = 0;
      for (const [index, table] of tables.entries()) {
        const spans = elements(table, "td").filter(cell => cell.attrs.some(attr => attr.name === "colspan" || attr.name === "rowspan"));
        assert.deepEqual(spans.map(span => [text(span), Number(span.attrs.find(attr => attr.name === "colspan")?.value ?? 1),
          Number(span.attrs.find(attr => attr.name === "rowspan")?.value ?? 1)]), merged ? expected[index] : []);
        for (const span of spans) {
          if (span.attrs.some(attr => attr.name === "colspan")) columns++;
          if (span.attrs.some(attr => attr.name === "rowspan")) rows++;
        }
        assert.equal(text(elements(table, "tr")[11]!).endsWith("12:11"), true);
      }
      assert.equal(columns, merged ? 8 : 0);
      assert.equal(rows, merged ? 4 : 0);
    }
  });
  it(`keeps sparse cells, covered values, links and fonts at their source columns (${route})`, async () => {
    const source = workbook([`<worksheet><sheetData><row r="2">${cell("B2", "Title &amp; more")}${cell("C2", "covered")}${cell("E2", "right")}</row><row r="4">${cell("E4", "below")}</row></sheetData><mergeCells><mergeCell ref="B2:D3"/><mergeCell ref="B5:D6"/></mergeCells><hyperlinks><hyperlink ref="B2" location="sheet-1"/><hyperlink ref="E4" location="sheet-1"/></hyperlinks></worksheet>`]);
    const document = parse(await convert(source, route)), rows = elements(document, "tr");
    assert.equal(rows.length, 6);
    assert.deepEqual(rows.map(row => elements(row, "td").map(text)), [[""], ["", "Title & more", "right"], [""], ["", "", "", "", "below"], ["", ""], [""]]);
    const title = elements(rows[1]!, "td")[1]!;
    assert.deepEqual(title.attrs, [{ name: "colspan", value: "3" }, { name: "rowspan", value: "2" }, { name: "style", value: "font-weight:bold;background-color:#FFFF00" }]);
    assert.equal(elements(title, "a")[0]!.attrs[0]!.value, "#sheet-1");
    assert.equal(elements(rows[3]!, "a")[0]!.attrs[0]!.value, "#sheet-1");
    assert.ok(!text(document).includes("covered"));
  });
  it(`counts only visible rows in merged HTML without revealing hidden labels (${route})`, async () => {
    const source = workbook([`<worksheet><sheetData><row>${cell("A1", "visible")}${cell("C1", "right")}</row><row hidden="1">${cell("A2", "hidden")}</row><row>${cell("C3", "right3")}</row><row hidden="true">${cell("A4", "private")}</row><row>${cell("A5", "covered")}${cell("C5", "right5")}</row></sheetData><mergeCells><mergeCell ref="A1:B3"/><mergeCell ref="A4:B5"/></mergeCells></worksheet>`]);
    const document = parse(await convert(source, route)), rows = elements(document, "tr");
    assert.deepEqual(rows.map(row => elements(row, "td").map(text)), [["visible", "right"], ["right3"], ["", "right5"]]);
    assert.equal(elements(rows[0]!, "td")[0]!.attrs.find(attr => attr.name === "rowspan")!.value, "2");
    assert.ok(!text(document).includes("private"));
  });
}

for (const mode of ["limit", "cancel"]) it(`preserves the destination and cleans retained merge backing on ${mode}`, async () => {
  const source = workbook([`<worksheet><sheetData><row>${cell("A1", "merged")}</row></sheetData><mergeCells><mergeCell ref="A1:J3"/></mergeCells></worksheet>`]);
  const fs = new MemoryFileSystem(), controller = new AbortController(), failure = new Error("cancel merge conversion");
  const saved = encode("existing output");
  await fs.writeFile("/input.xlsx", source); await fs.writeFile("/input.html", saved);
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const operation = runSofficeFileCli(["--convert-to", "html", "/input.xlsx"], { filesystem, signal: controller.signal,
    limits: mode === "limit" ? { maxOutputBytes: 20 } : {},
    inputBudget: { check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); } },
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
  await assert.rejects(operation, error => mode === "limit" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await fs.readFile("/input.xlsx"), source);
  assert.deepEqual(await fs.readFile("/input.html"), saved);
  assert.deepEqual((await fs.readdir("/")).map(entry => entry.name).sort(), ["input.html", "input.xlsx"]);
});
