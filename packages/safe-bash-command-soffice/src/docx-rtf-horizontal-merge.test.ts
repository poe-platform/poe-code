import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf, tokenizeRtf } from "safe-bash-command-unrtf";
import { parseFragment } from "parse5";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
// Attached document XML, with unrelated package parts removed for fast regression checks.
const merged = new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-merged.docx", import.meta.url)));
const control = new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-table-control.docx", import.meta.url)));
function document(rows: readonly (readonly number[])[]) {
  let marker = 0;
  const body = rows.map(row => "<w:tr>" + row.map(span => `<w:tc><w:tcPr><w:gridSpan w:val="${span}"/></w:tcPr><w:p><w:r><w:t>Cell ${++marker}</w:t></w:r></w:p></w:tc>`).join("") + "</w:tr>").join("");
  return createStoredZipArchive(Object.fromEntries(Object.entries({...docxMetadata,
    "word/document.xml": docxDocumentPrefix + "<w:tbl>" + body + "</w:tbl>" + docxDocumentSuffix
  }).map(([name, text]) => [name, encode(text)])));
}
async function inspect(output: Uint8Array) {
  const edges: number[][] = [], rows: string[][] = [];
  const signal = new AbortController().signal;
  for await (const token of tokenizeRtf(toByteSource(output), {signal})) {
    if (token.kind !== "control") continue;
    if (token.name === "trowd") edges.push([]);
    if (token.name === "cellx") edges.at(-1)!.push(token.parameter!);
  }
  let html = "";
  for await (const chunk of renderRtf(toByteSource(output), {format: "html", signal})) html += new TextDecoder().decode(chunk);
  const tree = parseFragment(html);
  type Node = typeof tree | typeof tree.childNodes[number];
  const text = (node: Node): string => "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
  function visit(node: Node) {
    if ("tagName" in node && node.tagName === "tr") rows.push([]);
    if ("tagName" in node && node.tagName === "td") rows.at(-1)!.push(text(node));
    if ("childNodes" in node) node.childNodes.forEach(visit);
  }
  visit(tree);
  return {edges, rows};
}
for (const route of ["command", "file"] as const) for (const [name, input, edges, rows] of [
  ["attached merge", merged, [[4320], [2160, 4320]], [["FirstSecond"], ["Third", "Fourth"]]],
  ["unmerged control", control, [[2160, 4320], [2160, 4320]], [["First", "Second"], ["Third", "Fourth"]]],
  ["middle merge", document([[1, 2, 1], [1, 1, 1, 1]]), [[2160, 6480, 8640], [2160, 4320, 6480, 8640]], [["Cell 1", "Cell 2", "Cell 3"], ["Cell 4", "Cell 5", "Cell 6", "Cell 7"]]],
  ["adjacent merges in final row", document([[1, 1, 1, 1, 1], [2, 3]]), [[2160, 4320, 6480, 8640, 10800], [4320, 10800]], [["Cell 1", "Cell 2", "Cell 3", "Cell 4", "Cell 5"], ["Cell 6", "Cell 7"]]]
] as const) it(`preserves ${name} cell occupancy and text once (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await inspect(await readFuseFile(fs, "/input.rtf")), {edges, rows});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally { await fs.destroy(); }
});
for (const failure of ["output limit", "cancellation"] as const) it(`preserves the merged source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous output");
  try {
    await writeFuseFile(fs, "/input.docx", merged); await writeFuseFile(fs, "/input.rtf", previous);
    const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), merged);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  } finally { await fs.destroy(); }
});
