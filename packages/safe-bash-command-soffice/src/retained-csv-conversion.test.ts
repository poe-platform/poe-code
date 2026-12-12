import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const format of ["txt", "md", "html", "docx", "pdf", "csv", "xlsx"]) for (const empty of [false, true]) it(`retains CSV ${format} conversion (${empty ? "empty" : "cells"})`, async () => {
  const fs = createMemoryFuseFileSystem(), path = "/input.csv", output = `/input.${format}`;
  const bytes = new TextEncoder().encode(empty ? "" : '\ufeffHeading," A,""B"" & café "\r\n42,"line\nnext",tail\r');
  await writeFuseFile(fs, path, bytes);
  const files = new Map([[path, bytes]]), args = ["--convert-to", format, path], expected = await runSofficeCli(args, files);
  const filesystem = fs;
  let stdout = "", stderr = "";
  const result = await runSofficeFileCli(args, { filesystem:filesystem,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.deepEqual({ ...result, stdout, stderr }, expected);
  const actual = await readFuseFile(fs, output), wanted = files.get(output)!;
  if (format === "pdf") {
    const a = PdfDocument.load(actual), b = PdfDocument.load(wanted);
    assert.equal(a.pageCount, b.pageCount); assert.deepEqual(a.getMetadata(), b.getMetadata());
    assert.equal(a.extractText(), b.extractText()); assert.deepEqual(a.getPage(0).renderToPng(), b.getPage(0).renderToPng());
  } else if (format === "docx" || format === "xlsx") assert.deepEqual(readZipArchiveEntries(actual), readZipArchiveEntries(wanted));
  else assert.deepEqual(actual, wanted);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [...new Set(["input.csv", `input.${format}`])].sort());
});

for (const text of ['""', ',', '\r\n', 'a"b,c', '"a"tail,b', '"unterminated', 'a,"b""', '"' + '""'.repeat(20000) + '",tail', '"' + 'é'.repeat(8191) + '""\r\nend",tail', 'a,'.repeat(3000)]) it(`preserves CSV boundary and error semantics (${text.length} bytes, ${text.slice(0, 10)})`, async () => {
  const fs = createMemoryFuseFileSystem(), bytes = new TextEncoder().encode(text);
  await writeFuseFile(fs, "/input.csv", bytes);
  const files = new Map([["/input.csv", bytes]]), args = ["--convert-to", "txt", "/input.csv"], expected = await runSofficeCli(args, files);
  const filesystem = fs;
  let stdout = "", stderr = "";
  const result = await runSofficeFileCli(args, { filesystem:filesystem,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.deepEqual({ ...result, stdout, stderr }, expected);
  if (!result.exitCode) assert.deepEqual(await readFuseFile(fs, "/input.txt"), files.get("/input.txt"));
  else assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input.csv"]);
});

for (const cell of ["first\nsecond", "first\n\nlast", "\nfirst\n", "wrapping words ".repeat(12), "abcdefghij".repeat(12)]) {
  it(`lays out buffered and retained CSV PDF cells identically (${JSON.stringify(cell)})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode(`"${cell}",neighbor\nafter,last`);
    const args = ["--convert-to", "pdf", "/input.csv"];
    const files = new Map([["/input.csv", bytes]]);
    try {
      await writeFuseFile(fs, "/input.csv", bytes);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.equal((await runSofficeFileCli(args, {
        filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
      })).exitCode, 0);
      const buffered = PdfDocument.load(files.get("/input.pdf")!);
      const retained = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(buffered.pageCount, retained.pageCount);
      assert.equal(buffered.extractText(), retained.extractText());
      assert.ok(!buffered.extractText().includes("?"));
      assert.deepEqual(buffered.getPage(0).renderToPng(), retained.getPage(0).renderToPng());
    } finally { await fs.destroy(); }
  });
}
