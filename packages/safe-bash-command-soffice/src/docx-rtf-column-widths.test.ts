import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
const widths = [720, 1440, 3600];
const three = createStoredZipArchive(Object.fromEntries(Object.entries({...docxMetadata,
  "word/document.xml": docxDocumentPrefix + '<w:p><w:r><w:t>Before</w:t></w:r></w:p><w:tbl><w:tblPr><w:tblW w:w="5760" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblInd w:w="720" w:type="dxa"/></w:tblPr><w:tblGrid>' + widths.map(width => `<w:gridCol w:w="${width}"/>`).join("") + '</w:tblGrid>' + [0, 1].map(row => '<w:tr>' + widths.map((width, column) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Cell${row}${column}</w:t></w:r></w:p></w:tc>`).join("") + '</w:tr>').join("") + '</w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p>' + docxDocumentSuffix
}).map(([name, text]) => [name, encode(text)])));

for (const route of ["command", "file"] as const) for (const [name, input, expected, indent] of [
  ["equal", new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-grid-equal.docx", import.meta.url))), [2880, 2880], 0],
  ["unequal", new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-grid-unequal.docx", import.meta.url))), [1440, 4320], 0],
  ["three indented", three, widths, 720]
] as const) it(`preserves DOCX ${name} table widths and editable cells (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    const output = await readFuseFile(fs, "/input.rtf");
    const rows: {left: number; edges: number[]; cells: number}[] = [];
    const insets: number[][] = [];
    const padding = new Map<string, number>();
    for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
      if (token.kind !== "control") continue;
      if (token.name === "trowd") rows.push({left: 0, edges: [], cells: 0});
      if (token.name === "trleft") rows.at(-1)!.left = token.parameter!;
      if (token.name.startsWith("clpad") && token.parameter !== undefined) padding.set(token.name, token.parameter);
      if (token.name === "cellx") {
        rows.at(-1)!.edges.push(token.parameter!);
        // LibreOffice reopens clpadt as left (the legacy left/top swap).
        insets.push(["t", "r"].flatMap(side => [padding.get(`clpadf${side}`)!, padding.get(`clpad${side}`)!]));
        padding.clear();
      }
      if (token.name === "cell") rows.at(-1)!.cells++;
    }
    assert.deepEqual(insets, Array.from({length: 2 * expected.length}, () => [3, 108, 3, 108]));
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.left, indent);
      assert.deepEqual(row.edges.map((edge, index) => edge - (index ? row.edges[index - 1]! : row.left)), expected);
      assert.equal(row.cells, expected.length);
    }
    for (const text of name === "three indented" ? ["Before", "After", "Cell00", "Cell01", "Cell02", "Cell10", "Cell11", "Cell12"] : ["Before", "First", "Second", "Third", "Fourth", "After"])
      assert.ok(new TextDecoder().decode(output).includes(text));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await fs.destroy(); }
});
