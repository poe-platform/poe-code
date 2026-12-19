import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdfseparateCommands } from "../../src/commands/pdfseparate/index.js";

it("preserves published pdfseparate diagnostics and successful page extraction through the shell", async () => {
  const doc = PdfDocument.create();
  for (let page = 1; page <= 3; page++) doc.addPage([100 + page, 200]);
  const input = doc.save(), fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(pdfseparateCommands());
  try {
    await writeFuseFile(fs, "/in.pdf", input);
    const help = await shell.exec("pdfseparate --help 2>/help.txt");
    assert.deepEqual([help.exitCode, help.stdout, help.stderr], [0, "", ""]);
    const text = new TextDecoder().decode(await readFuseFile(fs, "/help.txt"));
    assert.ok(text.startsWith("pdfseparate version 26.12.0\nCopyright 2005-2026 The Poppler Developers"));
    assert.ok(text.includes("  -l <int>       : last page to extract\n"));
    const invalid = await shell.exec("pdfseparate -f 20 -l 30 /in.pdf /page-%d.pdf");
    assert.deepEqual([invalid.exitCode, invalid.stdout, invalid.stderr], [99, "", "Internal Error: Illegal pageNo: 20(3)\n"]);
    assert.equal((await readFuseDirectory(fs, "/")).some(entry => new TextDecoder().decode(entry.name).startsWith("page-")), false);
    const valid = await shell.exec("pdfseparate -f 3 -l 3 /in.pdf /page.pdf");
    assert.deepEqual([valid.exitCode, valid.stdout, valid.stderr], [0, "", ""]);
    const output = PdfDocument.load(await readFuseFile(fs, "/page.pdf"));
    assert.equal(output.pageCount, 1);
    assert.equal(output.getPage(0).getSize().width, 103);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    await assert.rejects(readFuseDirectory(fs, "/tmp"), { code: "ENOENT" });
  } finally { await shell.dispose(); await fs.destroy(); }
});
