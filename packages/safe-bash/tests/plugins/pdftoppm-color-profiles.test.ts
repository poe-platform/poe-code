import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftoppmCommands } from "../../src/commands/pdftoppm/index.js";

test("published pdftoppm reads sandbox profiles and Cairo preserves output on profile failure", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(pdftoppmCommands());
  try {
    const document = PdfDocument.create();
    document.addPage([2, 2]).setRawContentStream(".5 g 0 0 2 2 re f");
    await writeFuseFile(fs, "/input.pdf", document.save());
    // D50 gray with a linear TRC: 50% luminance is about 188 in sRGB.
    const profile = new Uint8Array(160), view = new DataView(profile.buffer);
    for (const [at, value] of [[0, 160], [16, 0x47524159], [20, 0x58595a20], [36, 0x61637370], [128, 1], [132, 0x6b545243], [136, 144], [140, 16], [144, 0x63757276]]) view.setUint32(at!, value!);
    await writeFuseFile(fs, "/linear.icc", profile);
    const result = await shell.exec("pdftoppm -png -r 72 -singlefile -defaultgrayprofile /linear.icc /input.pdf /output");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/output.png");
    for (const component of decodePng(output).data.slice(0, 3)) assert.ok(Math.abs(component - 188) <= 1);
    const failure = await shell.exec("pdftocairo -png -singlefile -icc /missing.icc /input.pdf /output");
    assert.equal(failure.exitCode, 4);
    assert.equal(failure.stdout, ""); assert.ok(failure.stderr.includes("missing.icc"));
    assert.deepEqual(await readFuseFile(fs, "/output.png"), output);
  } finally { await shell.dispose(); await fs.destroy(); }
});
