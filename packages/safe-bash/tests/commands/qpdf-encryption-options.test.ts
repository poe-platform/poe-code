import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands } from "../../src/index.js";

test("qpdf encrypts, copies security, and decrypts with a file key through the shell", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const doc = PdfDocument.create(); doc.addPage();
    await writeFuseFile(fs, "/input.pdf", doc.save());
    const encrypted = await shell.exec("qpdf /input.pdf /encrypted.pdf --allow-weak-crypto --encrypt reader owner 128 --");
    assert.equal(encrypted.exitCode, 0, encrypted.stderr);
    const copied = await shell.exec("qpdf /input.pdf /copy.pdf --copy-encryption=/encrypted.pdf --encryption-file-password=reader");
    assert.equal(copied.exitCode, 0, copied.stderr);
    const output = PdfDocument.load(await readFuseFile(fs, "/copy.pdf"), { password: "owner" });
    assert.equal(output.cos.encryption?.revision, 3);
    const key = Buffer.from(output.cos.encryption!.fileKey).toString("hex");
    const decrypted = await shell.exec(`qpdf /copy.pdf /plain.pdf --decrypt --password-is-hex-key --password=${key}`);
    assert.equal(decrypted.exitCode, 0, decrypted.stderr);
    assert.equal(PdfDocument.load(await readFuseFile(fs, "/plain.pdf")).getPageCount(), 1);
  } finally { await shell.dispose(); await fs.destroy(); }
});
