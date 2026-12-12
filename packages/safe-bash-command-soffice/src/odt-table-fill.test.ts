import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

it("preserves authored ODT cell backgrounds behind text, with plain and transparent cells unfilled", async () => {
  const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-table-fill/odt-table-layout-${name}.odt`, import.meta.url)));
  const filled = fixture("fill"), parts = readZipArchiveEntries(filled);
  const content = new TextDecoder().decode(parts.get("content.xml"));
  assert.ok(content.includes('fo:background-color="#ffff00"'));
  parts.set("content.xml", new TextEncoder().encode(content.replace('fo:background-color="#ffff00"', 'fo:background-color="transparent"')));
  const displays = [];
  for (const input of [fixture("plain"), filled, createStoredZipArchive(Object.fromEntries(parts))]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      displays.push(pdf.getPage(0).evaluateDisplayList());
    } finally { await fs.destroy(); }
  }
  const [plain, yellow, transparent] = displays;
  assert.ok(plain && yellow && transparent);
  assert.deepEqual(plain.paths.filter(path => path.fillColor), []);
  assert.deepEqual(transparent.paths.filter(path => path.fillColor), []);
  const fills = yellow.paths.filter(path => path.fillColor);
  assert.deepEqual(fills.map(path => path.fillColor), Array(4).fill({r: 1, g: 1, b: 0}));
  assert.deepEqual(yellow.glyphs, plain.glyphs);
  assert.deepEqual(transparent.glyphs, plain.glyphs);
  assert.equal(yellow.glyphs.map(glyph => glyph.unicode).join(""), "R1C1R1C2R2C1R2C2After");
  assert.deepEqual(yellow.paths.filter(path => path.strokeColor), plain.paths.filter(path => path.strokeColor));
  // Each fill is confined to one cell; following body text is outside all fills.
  for (const [index, fill] of fills.entries()) {
    assert.equal(fill.segments.length, 1);
    const rect = fill.segments[0];
    assert.ok(rect?.kind === "rect", "Expected a cell rectangle");
    for (const glyph of yellow.glyphs.slice(index * 4, index * 4 + 4)) {
      assert.ok(glyph.bbox[0] >= rect.x && glyph.bbox[2] <= rect.x + rect.width);
      assert.ok(glyph.bbox[1] >= rect.y && glyph.bbox[3] <= rect.y + rect.height);
    }
    assert.ok(yellow.glyphs[16]!.bbox[3] < rect.y);
  }
  for (const [index, fill] of fills.entries()) {
    const paint = yellow.operations!.findIndex(operation => operation.kind === "path" && operation.value === fill);
    const text = yellow.operations!.findIndex(operation => operation.kind === "glyph" && operation.value === yellow.glyphs[index * 4]);
    assert.ok(paint >= 0 && text > paint, "Cell background is painted before its text");
  }
});
