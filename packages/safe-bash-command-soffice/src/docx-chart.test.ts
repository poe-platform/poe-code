import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const bar = new Uint8Array(readFileSync(new URL("./fixtures/inline-bar-chart.docx", import.meta.url)));
const extended = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"><w:body><w:p><w:r><w:drawing><cx:chart/></w:drawing></w:r></w:p></w:body></w:document>')});
const alternative = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body><mc:AlternateContent><mc:Choice Requires="cx"><w:p><w:r><w:drawing><cx:chart/></w:drawing></w:r></w:p></mc:Choice><mc:Fallback/></mc:AlternateContent></w:body></w:document>')});

for (const convert of [runSofficeCliSync, runSofficeCli]) {
  for (const [name, input] of [["bar", bar], ["extended", extended], ["alternative", alternative]] as const) {
    for (const exists of [false, true]) it(`${convert.name} rejects ${name} charts before PDF publication (existing: ${exists})`, async () => {
      const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
      const files = new Map([["/input.docx", input]]);
      if (exists) files.set("/input.pdf", previous);
      const result = await convert(["--headless", "--convert-to", "pdf", "/input.docx"], files);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(result.stderr.includes("Unsupported DOCX chart"), result.stderr);
      assert.ok(result.stderr.includes("image"), result.stderr);
      assert.deepEqual(files.get("/input.pdf"), exists ? previous : undefined);
      assert.deepEqual(files.get("/input.docx"), original);
    });
  }
  it(`${convert.name} permits inert chart parts without a document occurrence`, async () => {
    const input = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>No chart occurrence</w:t></w:r></w:p></w:body></w:document>'),
      "word/charts/chart1.xml": new TextEncoder().encode('<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>')
    });
    const files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(files.has("/input.pdf"));
  });
}

for (const cancelled of [false, true]) it(`streaming chart rejection preserves source and output (cancelled: ${cancelled})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", bar);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (cancelled) controller.abort(new Error("cancel chart export"));
    const command = createSofficeCommand();
    let diagnostic = "";
    const execute = async () => command.execute({command: command.name, cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    if (cancelled) await assert.rejects(execute);
    else {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(diagnostic.includes("Unsupported DOCX chart"), diagnostic);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), bar);
  } finally { await fs.destroy(); }
});
