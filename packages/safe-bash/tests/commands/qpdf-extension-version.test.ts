import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands } from "../../src/index.js";

for (const option of ["--min-version", "--force-version"]) test(`published qpdf ${option} supports PDF 1.7 extension encryption through Shell`, async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const input = PdfDocument.create(); input.addPage();
    await writeFuseFile(fs, "/input.pdf", input.save());
    const result = await shell.exec(`qpdf /input.pdf ${option}=1.7.8 --encrypt reader owner 256 -- /output.pdf`);
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    const bytes = await readFuseFile(fs, "/output.pdf");
    assert.equal(Buffer.from(bytes.subarray(0, 9)).toString(), "%PDF-1.7\n");
    const output = PdfDocument.load(bytes, { password: "reader" });
    assert.equal(output.cos.encryption?.revision, 6);
    const check = await shell.exec("qpdf --password=reader --check /output.pdf");
    assert.equal(check.exitCode, 0, check.stderr);
    assert.ok(check.stdout.includes("PDF Version: 1.7 extension level 8\n"));
    assert.equal((await shell.exec("qpdf --check /output.pdf")).exitCode, 2);
  } finally { await shell.dispose(); await fs.destroy(); }
});
