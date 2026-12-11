import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { parseFragment } from "parse5";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(table: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:table="table" xmlns:style="style" xmlns:fo="fo"><office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text><table:table>${table}</table:table><text:p>Following paragraph</text:p></office:text></office:body></office:document-content>`)});
}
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
for (const [name, body] of [
  ["merged cell", row.replace("<table:table-cell>", '<table:table-cell table:number-columns-spanned="2">')],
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
  const controller = new AbortController(), input = document(row), result = await convert(input, failure === "limit" ? 10 : undefined, controller.signal);
  if (failure === "cancellation") controller.abort();
  await assert.rejects(async () => result.run());
  assert.deepEqual(await readFuseFile(result.fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(result.fs, "/input.rtf"), result.previous);
});

it("rejects table images without replacing output", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-table-image.odt", import.meta.url))), result = await convert(input);
  assert.equal((await result.run()).exitCode, 1);
  assert.match(result.diagnostic(), /Unsupported ODT-to-RTF table image/);
  assert.deepEqual(await readFuseFile(result.fs, "/input.rtf"), result.previous);
  assert.deepEqual(await readFuseFile(result.fs, "/input.odt"), input);
});
