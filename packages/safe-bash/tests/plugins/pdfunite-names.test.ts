import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdfuniteCommands } from "../../src/commands/pdfunite/index.js";

test("published pdfunite retains named resources through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdfuniteCommands());
  try {
    const document = PdfDocument.create(); document.addPage([100, 100]);
    dictSet(document.cos.resolveDict(document.cos.rootRef)!, "Names", cosDict({
      JavaScript: cosDict({ Names: cosArray([cosString("script"), document.cos.allocateObject(cosDict({ S: cosName("JavaScript"), JS: cosString("void 0") }))]) }),
    }));
    const input = document.save();
    await writeFuseFile(fs, "/input.pdf", input); await mkdirFusePath(fs, "/scratch");
    const result = await shell.exec("pdfunite /input.pdf /input.pdf /output.pdf");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    const output = PdfDocument.load(await readFuseFile(fs, "/output.pdf"));
    assert.equal(output.pageCount, 2);
    const names = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Names"));
    assert.ok(names);
    const scripts = output.cos.resolveDict(dictGet(names, "JavaScript"))!;
    const pairs = output.cos.resolveArray(dictGet(scripts, "Names"))!;
    assert.equal(pairs.items.length, 2);
    const action = output.cos.resolveDict(pairs.items[1])!;
    const script = output.cos.resolve(dictGet(action, "JS"));
    assert.equal(script?.kind, "string");
    if (script?.kind === "string") assert.equal(new TextDecoder().decode(script.bytes), "void 0");
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
