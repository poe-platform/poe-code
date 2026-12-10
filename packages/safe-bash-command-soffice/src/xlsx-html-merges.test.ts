import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

// Apache POI test-data/spreadsheet/52447.xls at 52401ba0d834014c098a60873f24022ee401df3f,
// converted to XLSX after removing overwritten blank BIFF records and trailing padding.
// The control removes only mergeCells; all cell values and styles are unchanged.
function grid(html: string): { cells: string[][][]; spans: number[][][] } {
  type Node = DefaultTreeAdapterMap["node"];
  const descendants = (node: Node, tag: string): DefaultTreeAdapterMap["element"][] =>
    "tagName" in node && node.tagName === tag ? [node] : "childNodes" in node ? node.childNodes.flatMap(child => descendants(child, tag)) : [];
  const text = (node: Node): string => "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
  const spans: number[][][] = [];
  const cells = descendants(parse(html), "table").map((table, sheet) => {
    const rows: string[][] = [], occupied = new Set<string>();
    spans[sheet] = [];
    for (const [r, tr] of descendants(table, "tr").entries()) {
      const row = rows[r] ??= []; let column = 0;
      for (const td of descendants(tr, "td")) {
        while (occupied.has(`${r}:${column}`)) column++;
        const columns = Number(td.attrs.find(a => a.name === "colspan")?.value ?? 1);
        const height = Number(td.attrs.find(a => a.name === "rowspan")?.value ?? 1);
        if (columns > 1 || height > 1) spans[sheet]!.push([r, column, height, columns]);
        for (let y = r; y < r + height; y++) for (let x = column; x < column + columns; x++) {
          occupied.add(`${y}:${x}`); (rows[y] ??= [])[x] = "";
        }
        row[column] = text(td); column += columns;
      }
    }
    return rows.map(row => { while (row.at(-1) === "") row.pop(); return row; });
  });
  return { cells, spans };
}

for (const route of ["command", "async", "sync"]) it(`preserves all twelve ENERGY STAR HTML merges (${route})`, async () => {
  const source = new Uint8Array(readFileSync(new URL("./fixtures/merged-energy.xlsx", import.meta.url)));
  const before = source.slice(), files = new Map([["/input.xlsx", source]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", source);
  const args = ["--headless", "--convert-to", "html", "/input.xlsx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
  });
  assert.equal(result.exitCode, 0);
  const output = route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html")!;
  const html = new TextDecoder().decode(output);
  assert.equal(html.split(' colspan="').length - 1, 8);
  assert.equal(html.split(' rowspan="').length - 1, 4);
  for (const n of [1, 2, 3]) assert.ok(html.includes(`href="#sheet-${n}"`));
  const actual = grid(html);
  assert.deepEqual(actual.spans, [
    [[0, 1, 1, 9], [1, 1, 1, 3], [2, 1, 1, 8], [4, 1, 1, 7], [8, 1, 1, 5], [10, 1, 1, 8]],
    [[10, 1, 2, 1], [10, 2, 2, 1]],
    [[3, 1, 1, 3], [4, 1, 1, 2], [6, 1, 2, 1], [8, 1, 2, 1]]
  ]);
  const control = new Uint8Array(readFileSync(new URL("./fixtures/unmerged-energy.xlsx", import.meta.url)));
  const controlFiles = new Map([["/input.xlsx", control]]);
  await writeFuseFile(fs, "/input.xlsx", control);
  const controlResult = route === "sync" ? runSofficeCliSync(args, controlFiles) : route === "async" ? await runSofficeCli(args, controlFiles) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(controlResult.exitCode, 0);
  const unmerged = grid(new TextDecoder().decode(route === "command" ? await readFuseFile(fs, "/input.html") : controlFiles.get("/input.html")));
  assert.deepEqual(unmerged.spans, [[], [], []]);
  assert.deepEqual(actual.cells, unmerged.cells, "Values retain their source row and column without duplicate covered cells");
  assert.deepEqual(source, before);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  assert.deepEqual(output, files.get("/input.html"));
});

for (const route of ["sync", "async"]) it(`keeps sparse anchors, covered cells and hidden rows aligned (${route})`, async () => {
  const source = createStoredZipArchive({ "xl/worksheets/sheet1.xml": new TextEncoder().encode(
    '<worksheet><sheetData><row r="2"><c r="B2" t="inlineStr"><is><t>anchor</t></is></c><c r="C2" t="inlineStr"><is><t>covered</t></is></c><c r="D2" t="inlineStr"><is><t>after</t></is></c></row><row hidden="1"/><row r="4"><c r="D4" t="inlineStr"><is><t>below</t></is></c></row></sheetData><mergeCells><mergeCell ref="B2:C4"/></mergeCells><hyperlinks><hyperlink ref="D4" location="sheet-1"/></hyperlinks></worksheet>'
  ) });
  const files = new Map([["/input.xlsx", source]]), args = ["--convert-to", "html", "/input.xlsx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = new TextDecoder().decode(files.get("/input.html"));
  assert.ok(html.includes('<td colspan="2" rowspan="2">anchor</td><td>after</td>'));
  assert.ok(html.includes('<tr><td></td><td><a href="#sheet-1">below</a></td></tr>'));
  assert.ok(!html.includes("covered"));
});
