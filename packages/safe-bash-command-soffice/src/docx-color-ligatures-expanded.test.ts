import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-color-ligatures/expanded.json" with {type: "json"};
import preservation from "./fixtures/docx-color-ligatures/preservation.json" with {type: "json"};

// Recorded actual LibreOffice WASM 24.8.8 (Matbee 2.7.2). Genuine
// feature boundaries and excluded hosts retain their pre-change paint. Both routes retain paint controls qualified against historical PDF hashes;
// document metadata is covered separately from these color-boundary controls.
for (const sync of [false, true]) for (const expected of reference)
it(`qualifies color-boundary selection and paint (${expected.id}, sync ${sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-color-ligatures/${expected.id}.${expected.extension}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const fs = createMemoryFuseFileSystem(), path = `/${expected.id}.${expected.extension}`, files = new Map([[path, input]]), original = input.slice();
  try {
    await writeFuseFile(fs, path, input);
    const args = ["--headless", "--convert-to", "pdf", path];
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, path), original);
    const bytes = sync ? files.get(`/${expected.id}.pdf`)! : await readFuseFile(fs, `/${expected.id}.pdf`);
    const recorded = expected.outputs[sync ? "sync" : "command"];
    const qualified = preservation.cases.find(sample => sample.id === expected.id);
    if (qualified) {
      assert.equal(expected.sha256, qualified.inputSha256);
      assert.equal(recorded.sha256, qualified.before[sync ? "sync" : "command"].sha256);
      const pdf = PdfDocument.load(bytes);
      assert.equal(pdf.pageCount, qualified.pages.length);
      for (const [p, wanted] of qualified.pages.entries()) {
        const page = pdf.getPage(p), glyphs = page.evaluateDisplayList().glyphs;
        assert.equal(page.width, wanted.width); assert.equal(page.height, wanted.height);
        assert.deepEqual(glyphs.map(g => g.unicode), wanted.glyphs.map(g => g.text));
        const residuals: number[] = qualified.xResiduals[sync ? "sync" : "command"][p]!;
        assert.equal(residuals.length, glyphs.length);
        for (const [index, glyph] of glyphs.entries()) {
          const target = wanted.glyphs[index]!, context = `${expected.id} glyph ${index}, sync ${sync}`;
          assert.equal(glyph.fontName.replace("-Regular", ""), target.font.split("+").at(-1), context);
          assert.equal(glyph.fontSize, target.size, context); assert.deepEqual(glyph.color, target.color, context);
          assert.ok(Math.abs(page.height - glyph.baselineY - target.y) < 0.0001, `${context}: baseline`);
          // Keep measured portion/label origins explicit, separate from exact
          // reference advances. Never refresh whole-PDF source hashes as truth.
          assert.ok(Math.abs(glyph.matrix[4] - target.x - residuals[index]!) < 0.0001, `${context}: X residual`);
          const previous = wanted.glyphs[index - 1];
          if (previous && previous.font === target.font && previous.size === target.size
            && previous.y === target.y && previous.color.r === target.color.r
            && previous.color.g === target.color.g && previous.color.b === target.color.b) {
            assert.ok(Math.abs(glyph.matrix[4] - glyphs[index - 1]!.matrix[4] - (target.x - previous.x)) < 0.0001,
              `${context}: reference advance`);
          }
        }
      }
      return;
    }
    if (recorded.sha256 && !sync) {
      assert.ok("paintSha256" in recorded);
      assert.deepEqual(PdfDocument.load(bytes).getPages().map(page => createHash("sha256").update(JSON.stringify({width: page.width, height: page.height, display: page.evaluateDisplayList()})).digest("hex")), recorded.paintSha256);
      return;
    }
    const pdf = PdfDocument.load(bytes);
    if (expected.longLines.length) {
      assert.equal(pdf.pageCount, expected.longLines.length);
      let words = 0, spaces = 0;
      for (let p = 0; p < pdf.pageCount; p++) {
        const page = pdf.getPage(p), glyphs = page.evaluateDisplayList().glyphs;
        spaces += glyphs.filter(g => g.unicode === " ").length;
        const visible = glyphs.filter(g => g.unicode !== " ");
        let index = 0;
        for (const line of expected.longLines[p]!) for (let word = 0; word < line.words; word++) {
          for (const [i, text] of ["o", "ffi", "c", "e"].entries()) {
            const glyph = visible[index++]!;
            assert.equal(glyph.unicode, text);
            assert.equal(glyph.fontName, "Carlito-Regular"); assert.equal(glyph.fontSize, 24);
            assert.deepEqual(glyph.color, {r: i < 2 ? 0 : 1, g: 0, b: 0});
            assert.ok(Math.abs(page.height - glyph.baselineY - line.y) < 0.0001);
            assert.ok(Math.abs(glyph.matrix[4] - (72.1 + word * 59.55 + [0, 12.648, 32.05, 42.178][i]!)) < 0.0001, `page ${p} word ${word} glyph ${i}`);
          }
          words++;
        }
        assert.equal(index, visible.length);
      }
      assert.equal(words, 600);
      // Existing shaped soft wraps omit 85 separator glyphs; preserve their
      // current text behavior without claiming whole-input extraction parity.
      assert.equal(spaces, 514);
      return;
    }
    assert.equal(pdf.pageCount, recorded.pages.length);
    for (let p = 0; p < pdf.pageCount; p++) {
      const page = pdf.getPage(p), glyphs = page.evaluateDisplayList().glyphs;
      const wanted = recorded.pages[p]!;
      assert.deepEqual(glyphs.map(g => g.unicode), wanted.map(g => g.text));
      const ownOrigin = recorded.relative ? glyphs.find(g => g.fontSize === 24)!.matrix[4] : 0;
      const refOrigin = recorded.relative ? wanted.find(g => g.size === 24)!.x : 0;
      for (const [index, glyph] of glyphs.entries()) {
        const target = wanted[index]!;
        assert.equal(glyph.fontName.replace("-Regular", ""), target.font);
        assert.equal(glyph.fontSize, target.size); assert.deepEqual(glyph.color, target.color);
        assert.ok(Math.abs(page.height - glyph.baselineY - target.y) < 0.0001);
        if (!recorded.relative || glyph.fontSize === 24) assert.ok(Math.abs(glyph.matrix[4] - ownOrigin - (target.x - refOrigin)) < 0.0001, `glyph ${index} X`);
      }
      if (recorded.relative) assert.deepEqual(glyphs.filter(g => g.fontSize !== 24).map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, x: g.matrix[4], y: page.height - g.baselineY})), recorded.prefix);
    }
  } finally {await fs.destroy();}
});
