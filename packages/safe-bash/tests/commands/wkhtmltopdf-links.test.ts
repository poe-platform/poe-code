import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { wkhtmltopdfCommands } from "../../src/commands/wkhtmltopdf/index.js";

test("bundled wkhtmltopdf resolves local destinations and relative links from the shell directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/reports");
  await writeFuseFile(fs, "/reports/input.html", new TextEncoder().encode('<p><a href="#target">Local</a> gap <a href="help.html">Help</a></p><h1 id="target" class="page-break">Target</h1>'));
  const shell = new Shell({ fs, cwd: "/reports" }).use(wkhtmltopdfCommands());
  try {
    const result = await shell.exec("wkhtmltopdf -q input.html output.pdf");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    const doc = PdfDocument.load(await readFuseFile(fs, "/reports/output.pdf"));
    assert.equal(doc.pageCount, 2);
    const page = doc.cos.resolveDict(doc.getPage(0).ref)!;
    const refs = doc.cos.resolveArray(dictGet(page, "Annots"))!.items;
    assert.equal(refs.length, 2);
    const local = doc.cos.resolveDict(refs[0])!;
    assert.equal(dictGet(local, "A"), undefined);
    const target = doc.cos.resolveArray(dictGet(local, "Dest"))!.items[0]!;
    assert.ok(target.kind === "ref");
    assert.equal(target.objectNumber, doc.getPage(1).ref.objectNumber);
    const links = doc.getPage(0).getDisplayList().annotations;
    assert.equal(links[1]!.uri, "file:///reports/help.html");
    assert.ok(links[0]!.rect[2] < links[1]!.rect[0]);
  } finally { await shell.dispose(); }
});
