import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosStream, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, pdfseparateCommands } from "../../src/index.js";

test("published pdfseparate extracts a static XFA page through Shell", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(pdfseparateCommands());
  try {
    const source = PdfDocument.create();
    source.addPage().drawText("Static form page", { x: 20, y: 30 });
    const xml = new TextEncoder().encode('<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"/>');
    const packet = source.cos.allocateObject(cosStream(cosDict({}), xml));
    dictSet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([]), XFA: cosArray([cosString("template"), packet]) }));
    const input = source.save(); await writeFuseFile(fs, "/in.pdf", input);
    const result = await shell.exec("pdfseparate /in.pdf /page-%d.pdf");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    const output = PdfDocument.load(await readFuseFile(fs, "/page-1.pdf"));
    assert.equal(output.pageCount, 1); assert.match(output.extractText(), /Static form page/);
    const form = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"));
    assert.ok(form);
    const xfa = output.cos.resolveArray(dictGet(form, "XFA")); assert.equal(xfa?.items.length, 2);
    const copied = output.cos.resolve(xfa!.items[1]);
    assert.equal(copied?.kind, "stream");
    if (copied?.kind !== "stream") throw new Error("Expected XFA stream");
    assert.deepEqual(output.cos.decodeStream(copied), xml);
  } finally { await shell.dispose(); await fs.destroy(); }
});
