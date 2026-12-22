import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import references from "./fixtures/odt-index-portions/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare each marker with its
// plain control so the regression isolates interior paint boundaries.
async function convert(reference: typeof references[number]) {
  const input = readFileSync(new URL(`./fixtures/odt-index-portions/${reference.name}.odt`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {},
      signal: new AbortController().signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), Uint8Array.from(input));
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    const display = page.evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), reference.text);
    assert.equal(display.images.length, 0);
    assert.equal(display.paths.length, 0);
    return display.glyphs;
  } finally {await fs.destroy();}
}

for (const family of ["arial", "times", "courier"]) it(`retains ODT index and bookmark paint boundaries in ${family}`, async t => {
  const plain = await convert(references.find(r => r.family === family && r.mode === "plain")!);
  for (const reference of references.filter(r => r.family === family && r.mode !== "plain")) await t.test(reference.mode, async () => {
    const glyphs = await convert(reference);
    for (const [i, glyph] of glyphs.entries()) {
      const control = plain[i]!, delta = glyph.matrix[4] - control.matrix[4];
      assert.ok(Math.abs(delta - reference.xDeltaFromPlain[i]!) < 0.0001,
        `${reference.name} glyph ${i} (${glyph.unicode}): delta ${delta}, expected ${reference.xDeltaFromPlain[i]}`);
      assert.equal(glyph.baselineY, control.baselineY);
      assert.equal(glyph.fontName, control.fontName);
      assert.equal(glyph.fontSize, control.fontSize);
      assert.deepEqual(glyph.color, control.color);
      if (family === "courier" || i < 7 || i >= 19) assert.deepEqual(glyph.matrix, control.matrix);
    }
  });
});
