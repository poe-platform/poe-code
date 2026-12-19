import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftotextCommands } from "../../src/commands/pdftotext/index.js";

test("bundled pdftotext falls back to the user password and rejects the wrong role", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Protected text", { x: 10, y: 100 });
  const input = doc.save({ encrypt: { revision: 3, userPassword: "reader", ownerPassword: "owner", permissions: { copy: false } } });
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftotextCommands());
  try {
    await writeFuseFile(fs, "/input.pdf", input);
    for (const args of ["-opw wrong -upw reader", "-opw owner -upw wrong"]) {
      const result = await shell.exec(`pdftotext ${args} /input.pdf -`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "Protected text\n\n\f", ""]);
    }
    const substitution = await shell.exec("text=$(pdftotext -opw wrong -upw reader /input.pdf -); [[ \"$text\" == $'Protected text\\n\\n\\f' ]]");
    assert.deepEqual([substitution.exitCode, substitution.stdout, substitution.stderr], [0, "", ""]);
    const original = new TextEncoder().encode("existing output");
    await writeFuseFile(fs, "/output.txt", original);
    const rejected = await shell.exec("pdftotext -upw owner /input.pdf /output.txt");
    assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr], [1, "", "Command Line Error: Incorrect password\n"]);
    assert.deepEqual(await readFuseFile(fs, "/output.txt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    await assert.rejects(readFuseDirectory(fs, "/scratch"), { code: "ENOENT" });
  } finally { await shell.dispose(); await fs.destroy(); }
});
