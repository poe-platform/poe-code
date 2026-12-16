import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, getPdfEncryptionInfo } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, pdftkCommands } from "../../src/index.js";

for (const flags of ["user_pw reader owner_pw owner", "encrypt_128bit"]) {
  test(`published pdftk encryption defaults: ${flags}`, async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(pdftkCommands());
    try {
      const source = PdfDocument.create();
      source.addPage().drawText("Protected content", { x: 20, y: 30 });
      const input = source.save();
      await writeFuseFile(fs, "/in.pdf", input);
      const result = await shell.exec(`pdftk /in.pdf output /out.pdf ${flags}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      const decoded = PdfDocument.load(await readFuseFile(fs, "/out.pdf"), { password: flags === "encrypt_128bit" ? "" : "reader" });
      assert.equal(decoded.cos.encryption?.revision, 3);
      assert.equal(decoded.cos.encryption.fileKey.length, 16);
      assert.equal(decoded.extractText().trim(), "Protected content");
      if (flags === "encrypt_128bit") assert.equal(getPdfEncryptionInfo(decoded.cos.encryption).ownerPasswordMatched, true);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
