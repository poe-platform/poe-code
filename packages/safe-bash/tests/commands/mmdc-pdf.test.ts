import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { mmdcCommands } from "../../src/commands/mmdc/index.js";

test("installed mmdc writes Letter and fitted vector PDFs through Safe Bash", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mmdcCommands());
  const source = new TextEncoder().encode('flowchart LR; A["Start α"]-->B[Finish]');
  try {
    await writeFuseFile(fs, "/diagram.mmd", source);
    for (const fit of [false, true]) {
      const result = await shell.exec(`mmdc -i /diagram.mmd -o /diagram.pdf -w 320 -H 160 -q${fit ? " --pdfFit" : ""}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const page = PdfDocument.load(await readFuseFile(fs, "/diagram.pdf")).getPage(0);
      assert.deepEqual(page.getSize(), fit ? { width: 240, height: 120 } : { width: 612, height: 792 });
      assert.ok(page.extractText().includes("Start α"));
      assert.ok(page.extractText().includes("Finish"));
      assert.equal(page.getDisplayList().images.length, 0);
    }
    assert.deepEqual(await readFuseFile(fs, "/diagram.mmd"), source);
    const svg = await shell.exec("mmdc -i /diagram.mmd -o -");
    assert.equal(svg.exitCode, 0, svg.stderr);
    assert.ok(svg.stdout.includes("Start α"));
  } finally { await shell.dispose(); }
});
