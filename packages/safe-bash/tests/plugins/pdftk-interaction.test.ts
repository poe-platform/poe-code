import { printfCommands } from "../../src/commands/printf/index.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, pdftkCommands } from "../../src/index.js";

test("published pdftk reads piped prompt answers and keeps verbose output off PDF stdout", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(pdftkCommands()).use(printfCommands());
  try {
    const doc = PdfDocument.create(); doc.addPage();
    await writeFuseFile(fs, "/in.pdf", doc.save());
    const result = await shell.exec("printf '/in.pdf\\nreader\\n' | pdftk PROMPT output - user_pw PROMPT verbose > /out.pdf");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Input PDF filename/);
    assert.match(result.stderr, /Done/);
    assert.ok(!result.stderr.includes("reader"));
    assert.equal(PdfDocument.load(await readFuseFile(fs, "/out.pdf"), { password: "reader" }).pageCount, 1);
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("published pdftk honors an overwrite refusal", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(pdftkCommands()).use(printfCommands());
  try {
    const doc = PdfDocument.create(); doc.addPage();
    const sentinel = new TextEncoder().encode("keep");
    await writeFuseFile(fs, "/in.pdf", doc.save());
    await writeFuseFile(fs, "/out.pdf", sentinel);
    const result = await shell.exec("printf 'n\\n' | pdftk /in.pdf output /out.pdf do_ask");
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /Overwrite/);
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), sentinel);
  } finally { await shell.dispose(); await fs.destroy(); }
});
