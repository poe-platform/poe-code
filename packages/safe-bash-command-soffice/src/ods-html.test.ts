import assert from "node:assert/strict";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const cell = (text: string) => `<table:table-cell office:value-type="string"><text:p>${text}</text:p></table:table-cell>`;
const source = createStoredZipArchive({ "content.xml": encode(`<office:document-content
 xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
 xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet>
 <table:table table:name="Grid"><table:table-row table:number-rows-repeated="2"/>
 <table:table-row><table:table-cell table:number-columns-repeated="2"/>${cell("Left &amp; &lt;right&gt;")}<table:table-cell/>${cell("Right")}</table:table-row>
 <table:table-row/>
 <table:table-row table:number-rows-repeated="2">${cell("Bottom")}<table:table-cell table:number-columns-repeated="3"/>${cell("End")}<table:table-cell table:number-columns-repeated="16379"/></table:table-row>
 <table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="16384"/></table:table-row></table:table>
 <table:table table:name="Merged"><table:table-row><table:table-cell office:value-type="string" table:number-columns-spanned="2" table:number-rows-spanned="2"><text:p>Merged</text:p></table:table-cell><table:covered-table-cell/>${cell("C1")}</table:table-row>
 <table:table-row><table:covered-table-cell table:number-columns-repeated="2"/>${cell("C2")}</table:table-row></table:table>
 </office:spreadsheet></office:body></office:document-content>`) });

type Node = DefaultTreeAdapterMap["node"];
function elements(node: Node, tag: string): DefaultTreeAdapterMap["element"][] {
  return [...("tagName" in node && node.tagName === tag ? [node] : []), ...("childNodes" in node ? node.childNodes.flatMap(child => elements(child, tag)) : [])];
}
function text(node: Node): string { return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : ""; }

for (const route of ["sdk", "command"]) it(`preserves ODS HTML coordinates and merged sheets via ${route}`, async () => {
  let bytes: Uint8Array;
  const args = ["--headless", "--convert-to", "html", "/grid.ods"];
  if (route === "sdk") {
    const files = new Map([["/grid.ods", source]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(files.get("/grid.ods"), source);
    bytes = files.get("/grid.html")!;
  } else {
    const fs = new MemoryFileSystem(); await fs.writeFile("/grid.ods", source);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await fs.readFile("/grid.ods"), source);
    bytes = await fs.readFile("/grid.html");
  }
  assert.ok(bytes.length < 10000, "trailing empty areas are not expanded");
  const tables = elements(parse(new TextDecoder().decode(bytes)), "table");
  assert.equal(tables.length, 2);
  assert.deepEqual(elements(tables[0]!, "tr").map(row => elements(row, "td").map(text)), [
    ["", "", "", "", ""], ["", "", "", "", ""], ["", "", "Left & <right>", "", "Right"],
    ["", "", "", "", ""], ["Bottom", "", "", "", "End"], ["Bottom", "", "", "", "End"]
  ]);
  const rows = elements(tables[1]!, "tr");
  assert.deepEqual(rows.map(row => elements(row, "td").map(text)), [["Merged", "C1"], ["C2"]]);
  const merged = elements(rows[0]!, "td")[0]!;
  assert.equal(merged.attrs.find(attr => attr.name === "colspan")?.value, "2");
  assert.equal(merged.attrs.find(attr => attr.name === "rowspan")?.value, "2");
});

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// sc/qa/unit/data/ods/tdf134161.ods (MPL-2.0).
// SHA256: 9dd57a6ae1fbafcdd91e554990c0f0ad83052b4a01784c564a5eeb5c6ebe39fa.
it("keeps the trading workbook's headings and U2 value in their original columns", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("./fixtures/html-grid.ods", import.meta.url));
  const files = new Map<string, Uint8Array>([["/input.ods", source]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = files.get("/input.html")!;
  assert.ok(bytes.length < 1000000);
  const tables = elements(parse(new TextDecoder().decode(bytes)), "table");
  assert.equal(tables.length, 2);
  const rows = elements(tables[0]!, "tr");
  const first = elements(rows[0]!, "td").map(text);
  assert.equal(first[0], "");
  assert.equal(first[1], "VRSN");
  const grid: string[][] = [];
  for (const [row, node] of rows.entries()) {
    grid[row] ??= [];
    let column = 0;
    for (const cell of elements(node, "td")) {
      while (grid[row]![column] !== undefined) column++;
      const width = Number(cell.attrs.find(attr => attr.name === "colspan")?.value ?? 1);
      const height = Number(cell.attrs.find(attr => attr.name === "rowspan")?.value ?? 1);
      for (let y = row; y < row + height; y++) {
        grid[y] ??= [];
        for (let x = column; x < column + width; x++) grid[y]![x] = text(cell);
      }
      column += width;
    }
  }
  assert.equal(grid[1]![20], "$50,000");
  assert.ok(rows.length < 1000);
});
