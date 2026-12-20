import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftoppmCommands } from "../../src/commands/pdftoppm/index.js";

test("bundled pdftoppm rejects conflicting colors without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftoppmCommands());
  const document = PdfDocument.create();
  document.addPage([24, 24]);
  const input = document.save(), existing = new TextEncoder().encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.pdf", input);
    await writeFuseFile(fs, "/page.png", existing);
    for (const flags of ["-gray -mono", "-mono -gray"]) {
      // Recorded Poppler 24.02.0: exit 99, usage stderr, and empty stdout.
      const result = await shell.exec(`pdftoppm -png -r 72 -singlefile ${flags} /input.pdf /page`);
      assert.equal(result.exitCode, 99);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("Usage: pdftoppm"));
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
      assert.deepEqual(await readFuseFile(fs, "/page.png"), existing);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "page.png"]);
    }
    const result = await shell.exec("pdftoppm -png -r 72 -singlefile -mono /input.pdf /page");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual((await readFuseFile(fs, "/page.png")).slice(0, 8), Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
