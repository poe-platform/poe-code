import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert exports a localized styled object with reproducible PDF metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    const svg = '<svg width="20" height="20"><rect width="20" height="20" fill="black"/><g id="card" transform="translate(3 4)"><switch><rect systemLanguage="fr" width="8" height="4"/><rect width="2" height="2"/></switch></g></svg>';
    await writeFuseFile(fs, "/diagram.svg", new TextEncoder().encode(svg));
    await writeFuseFile(fs, "/theme.css", new TextEncoder().encode("rect { fill: blue }"));
    const result = await shell.exec("LANG=fr_FR.UTF-8 SOURCE_DATE_EPOCH=946684800 rsvg-convert --export-id=card --stylesheet=/theme.css --format=pdf --output=/result.pdf /diagram.svg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const bytes = await readFuseFile(fs, "/result.pdf");
    const pdf = PdfDocument.load(bytes);
    assert.deepEqual(pdf.getPage(0).getSize(), { width: 6, height: 3 });
    assert.equal(pdf.cos.getInfoString("CreationDate"), "D:20000101000000Z");
    assert.deepEqual(pdf.getPage(0).evaluateDisplayList().paths[0]?.fillColor, { r: 0, g: 0, b: 1 });
    const invalid = await shell.exec("rsvg-convert --export-id=missing --output=/result.pdf /diagram.svg");
    assert.equal(invalid.exitCode, 1);
    assert.ok(invalid.stderr.includes("export ID"));
    assert.deepEqual(await readFuseFile(fs, "/result.pdf"), bytes);
  } finally { await shell.dispose(); }
});
