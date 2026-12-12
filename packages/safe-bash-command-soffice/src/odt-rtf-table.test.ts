import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf, tokenizeRtf } from "safe-bash-command-unrtf";
import { parseFragment } from "parse5";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(table: string, styles = "", tableStyle = "") {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:table="table" xmlns:style="style" xmlns:fo="fo"><office:automatic-styles>${styles}<style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text><table:table${tableStyle ? ` table:style-name="${tableStyle}"` : ""}>${table}</table:table><text:p>Following paragraph</text:p></office:text></office:body></office:document-content>`)});
}
const merged = '<table:table-row><table:table-cell table:number-columns-spanned="2"><text:p><text:span text:style-name="Bold">BOLD cell</text:span></text:p></table:table-cell><table:covered-table-cell/></table:table-row>';
const row = '<table:table-row><table:table-cell><text:p><text:span text:style-name="Bold">BOLD cell</text:span></text:p></table:table-cell><table:table-cell><text:p>PLAIN cell</text:p></table:table-cell></table:table-row>';
async function convert(input: Uint8Array, maxOutputBytes?: number, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), previous = encode("previous output");
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.rtf", previous);
  let diagnostic = "";
  const run = async () => createSofficeCommand({limits: maxOutputBytes === undefined ? {} : {maxOutputBytes}}).execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.odt"]), signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
  return {fs, previous, run, diagnostic: () => diagnostic};
}
async function html(bytes: Uint8Array) {
  let result = "";
  for await (const chunk of renderRtf(toByteSource(bytes), {format: "html", signal: new AbortController().signal})) result += new TextDecoder().decode(chunk);
  return result;
}
for (const [name, input, rows] of [
  ["reported fixture", new Uint8Array(await readFile(new URL("./fixtures/odt-table-bold.odt", import.meta.url))), 1],
  ["multiple rows", document(row + row), 2]
] as const) it(`exports ${name} as separate styled RTF cells`, async () => {
  const result = await convert(input);
  assert.equal((await result.run()).exitCode, 0, result.diagnostic());
  const output = await html(await readFuseFile(result.fs, "/input.rtf"));
  const tree = parseFragment(output);
  const cells: string[] = [], bold: boolean[] = [];
  function visit(node: typeof tree | (typeof tree.childNodes)[number]) {
    if ("tagName" in node && node.tagName === "td") {
      const text = (entry: typeof node.childNodes[number]): string => "value" in entry ? entry.value : "childNodes" in entry ? entry.childNodes.map(text).join("") : "";
      cells.push(node.childNodes.map(text).join(""));
      const isBold = (entry: typeof node.childNodes[number]): boolean => "tagName" in entry && entry.tagName === "strong" || "childNodes" in entry && entry.childNodes.some(isBold);
      bold.push(node.childNodes.some(isBold));
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  }
  visit(tree);
  assert.deepEqual(cells, Array.from({length: rows}, () => ["BOLD cell", "PLAIN cell"]).flat());
  assert.deepEqual(bold, Array.from({length: rows}, () => [true, false]).flat());
  assert.equal(output.split("<tr>").length - 1, rows);
  assert.equal(output.split("<strong>").length - 1, rows);
  if (rows === 2) assert.ok(output.indexOf("Following paragraph") > output.indexOf("</table>"));
  assert.deepEqual(await readFuseFile(result.fs, "/input.odt"), input);
});
for (const [name, input, boundaries, content] of [
  ["reported horizontal merge", new Uint8Array(await readFile(new URL("./fixtures/odt-merged-two-cells.odt", import.meta.url))), [[1]], [["BOLD cell"]]],
  ["merged row above ordinary cells", document(merged + row), [[1], [0.5, 1]], [["BOLD cell"], ["BOLD cell", "PLAIN cell"]]],
  ["partial row merge", document(merged.replace("</table:table-row>", '<table:table-cell><text:p>Right cell</text:p></table:table-cell></table:table-row>')), [[2 / 3, 1]], [["BOLD cell", "Right cell"]]]
] as const) it(`preserves ${name} occupancy and styled text once`, async () => {
  const result = await convert(input);
  assert.equal((await result.run()).exitCode, 0, result.diagnostic());
  const output = await readFuseFile(result.fs, "/input.rtf");
  const edges: number[][] = [];
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind !== "control") continue;
    if (token.name === "trowd") edges.push([]);
    if (token.name === "cellx") edges.at(-1)!.push(token.parameter!);
  }
  const width = edges[0]!.at(-1)!;
  assert.deepEqual(edges.map(row => row.map(edge => edge / width)), boundaries);
  const rendered = await html(output), tree = parseFragment(rendered);
  const text = (node: typeof tree | typeof tree.childNodes[number]): string => "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
  const rows: string[][] = [], bold: string[] = [];
  function visit(node: typeof tree | typeof tree.childNodes[number]) {
    if ("tagName" in node && node.tagName === "tr") rows.push([]);
    if ("tagName" in node && node.tagName === "td") rows.at(-1)!.push(text(node));
    if ("tagName" in node && node.tagName === "strong") bold.push(text(node));
    if ("childNodes" in node) node.childNodes.forEach(visit);
  }
  visit(tree);
  assert.deepEqual(rows, content);
  assert.deepEqual(bold, content.map(() => "BOLD cell"));
  if (name !== "reported horizontal merge") assert.ok(rendered.indexOf("Following paragraph") > rendered.indexOf("</table>"));
  assert.deepEqual(await readFuseFile(result.fs, "/input.odt"), input);
});
for (const [name, body] of [
  ["merge missing its covered cell", row.replace("<table:table-cell>", '<table:table-cell table:number-columns-spanned="2">')],
  ["vertical merge", merged.replace('table:number-columns-spanned="2"', 'table:number-rows-spanned="2"')],
  ["extra covered cell", merged.replace("<table:covered-table-cell/>", "<table:covered-table-cell/><table:covered-table-cell/>")],
  ["unfinished merge", merged.replace('table:number-columns-spanned="2"', 'table:number-columns-spanned="3"')],
  ...["0", "-1", "1.5", "NaN", "9007199254740992"].map(value => [`invalid span ${value}`, merged.replace('table:number-columns-spanned="2"', `table:number-columns-spanned="${value}"`)]),
  ["repeated row", row.replace("<table:table-row>", '<table:table-row table:number-rows-repeated="2">')],
  ["covered cell", '<table:table-row><table:covered-table-cell/></table:table-row>'],
  ["repeated cell", row.replace("<table:table-cell>", '<table:table-cell table:number-columns-repeated="2">')],
  ["nested table", row.replace("BOLD cell", `<table:table>${row}</table:table>`)]
]) it(`rejects ${name} atomically`, async () => {
  const input = document(body!), result = await convert(input);
  assert.equal((await result.run()).exitCode, 1);
  assert.deepEqual(await readFuseFile(result.fs, "/input.rtf"), result.previous);
  assert.deepEqual(await readFuseFile(result.fs, "/input.odt"), input);
  assert.equal((await readFuseDirectory(result.fs, "/")).length, 2);
});
it("streams a large styled cell and preserves subsequent cells", async () => {
  const value = "a".repeat(16383) + "é😀" + "b".repeat(16384), result = await convert(document(row.replace("BOLD cell", value)));
  assert.equal((await result.run()).exitCode, 0, result.diagnostic());
  const output = await html(await readFuseFile(result.fs, "/input.rtf"));
  assert.ok(output.includes(value)); assert.ok(output.includes("PLAIN cell"));
});
for (const failure of ["limit", "cancellation"]) it(`preserves table input and output on ${failure}`, async () => {
  const controller = new AbortController(), input = document(merged + row), result = await convert(input, failure === "limit" ? 10 : undefined, controller.signal);
  if (failure === "cancellation") controller.abort();
  await assert.rejects(async () => result.run());
  assert.deepEqual(await readFuseFile(result.fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(result.fs, "/input.rtf"), result.previous);
});

it("retains the PNG in its source cell before the adjacent text cell", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-table-image.odt", import.meta.url))), result = await convert(input);
  assert.equal((await result.run()).exitCode, 0, result.diagnostic());
  const output = new TextDecoder().decode(await readFuseFile(result.fs, "/input.rtf"));
  const picture = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
  const cells = output.split("\\cell}");
  assert.equal(cells.length, 3);
  assert.ok(cells[0]!.includes("\\intbl"));
  assert.ok(cells[0]!.includes(Buffer.from(picture).toString("hex")));
  assert.ok(!cells[0]!.includes("BESIDE"));
  assert.ok(cells[1]!.includes("BESIDE image"));
  assert.equal(output.split("\\pict").length - 1, 1);
  assert.deepEqual(await readFuseFile(result.fs, "/input.odt"), input);
});

for (const [name, boundaries] of [["equal", [2880, 5760]], ["unequal", [1440, 5760]]] as const) {
  it(`preserves authored ${name} column widths in editable RTF cells`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-grid-${name}.odt`, import.meta.url)));
    const result = await convert(input);
    assert.equal((await result.run()).exitCode, 0, result.diagnostic());
    const output = await readFuseFile(result.fs, "/input.rtf"), edges: number[] = [];
    for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
      if (token.kind === "control" && token.name === "cellx") edges.push(token.parameter!);
    }
    assert.deepEqual(edges, boundaries);
    const rendered = await html(output);
    assert.ok(rendered.includes("BOLD cell"));
    assert.ok(rendered.includes("PLAIN cell"));
    assert.deepEqual(await readFuseFile(result.fs, "/input.odt"), input);
  });
}

for (const [name, styles, columns, total, boundaries] of [
  ["repeated equal columns", '<style:style style:name="Col" style:family="table-column"><style:table-column-properties style:column-width="90pt"/></style:style>', '<table:table-column table:style-name="Col" table:number-columns-repeated="2"/>', "180pt", [[3600], [1800, 3600]]],
  ["inherited unequal columns", '<style:style style:name="Base" style:family="table-column"><style:table-column-properties style:column-width="1in"/></style:style><style:style style:name="Col" style:family="table-column" style:parent-style-name="Base"/><style:style style:name="Wide" style:family="table-column"><style:table-column-properties style:column-width="3in"/></style:style>', '<table:table-column table:style-name="Col"/><table:table-column table:style-name="Wide"/>', "4in", [[5760], [1440, 5760]]],
  ["relative columns", '<style:style style:name="Col" style:family="table-column"><style:table-column-properties style:rel-column-width="1*"/></style:style><style:style style:name="Wide" style:family="table-column"><style:table-column-properties style:rel-column-width="3*"/></style:style>', '<table:table-column table:style-name="Col"/><table:table-column table:style-name="Wide"/>', "6in", [[8640], [2160, 8640]]],
  ["table width without column declarations", "", "", "5in", [[7200], [3600, 7200]]],
  ["column widths without table width", '<style:style style:name="Col" style:family="table-column"><style:table-column-properties style:column-width="90pt"/></style:style>', '<table:table-column table:style-name="Col" table:number-columns-repeated="2"/>', "", [[3600], [1800, 3600]]]
] as const) it(`preserves ${name} through merged and ordinary rows`, async () => {
  const input = document(columns + merged + row, styles + `<style:style style:name="Table" style:family="table"><style:table-properties${total ? ` style:width="${total}"` : ""}/></style:style>`, "Table");
  const result = await convert(input);
  assert.equal((await result.run()).exitCode, 0, result.diagnostic());
  const edges: number[][] = [];
  for await (const token of tokenizeRtf(toByteSource(await readFuseFile(result.fs, "/input.rtf")), {signal: new AbortController().signal})) {
    if (token.kind !== "control") continue;
    if (token.name === "trowd") edges.push([]);
    if (token.name === "cellx") edges.at(-1)!.push(token.parameter!);
  }
  assert.deepEqual(edges, boundaries);
  assert.deepEqual(await readFuseFile(result.fs, "/input.odt"), input);
});
