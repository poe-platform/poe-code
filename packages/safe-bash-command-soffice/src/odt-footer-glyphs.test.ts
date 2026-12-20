import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, type PdfPlacedGlyph} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import recorded from "./fixtures/odt-footer-glyphs.json" with {type: "json"};

// Recorded Matbee converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Footer X and outline coordinates are local
// to the first glyph and each glyph respectively; page origin is independent.
function outlineHash(glyph: PdfPlacedGlyph) {
  assert.ok(glyph.outline?.segments.length || glyph.unicode === " ");
  const local = glyph.outline?.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
    [key, typeof value === "number" ? Math.round((value - glyph.matrix[key.startsWith("x") ? 4 : 5]) * 1e6 + 1e-7) / 1e6 : value])));
  return createHash("sha256").update(JSON.stringify(local)).digest("hex");
}

for (const [name, reference] of Object.entries(recorded.footers)) it(`paints ODT footer physical glyphs and relative advances: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-glyphs/${name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    const glyphs = page.evaluateDisplayList().glyphs;
    for (const kind of ["body", "footer"] as const) {
      const expected = kind === "body" ? recorded.body : reference, actual = glyphs.filter(g => (g.baselineY < 100) === (kind === "footer"));
      assert.equal(actual.map(g => g.unicode).join(""), expected.text);
      for (const [index, glyph] of actual.entries()) {
        assert.equal(glyph.fontName, expected.font);
        assert.equal(glyph.fontSize, expected.size);
        assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
        assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.001);
        const x = glyph.matrix[4] - (kind === "footer" ? actual[0]!.matrix[4] : 0);
        assert.ok(Math.abs(x - expected.x[index]!) < 0.001, `${kind} glyph ${index}: x=${x}, expected ${expected.x[index]}`);
        assert.ok(Math.abs(glyph.advanceWidth - expected.widths[index]!) < 0.001);
        assert.equal(outlineHash(glyph), (expected.outlines as Record<string, string>)[glyph.unicode]);
      }
    }
  } finally {await fs.destroy();}
});
