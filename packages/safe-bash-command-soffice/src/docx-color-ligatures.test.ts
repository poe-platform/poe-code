import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-color-ligatures/reference.json" with {type: "json"};

// Actual LibreOffice WASM 24.8.8, Matbee 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. A cross-color cluster
// takes its initial character's paint; subsequent characters keep their color.
for (const sync of [false, true]) for (const expected of reference)
it(`preserves recorded Latin cluster colors (${expected.id}, sync ${sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-color-ligatures/${expected.id}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const fs = createMemoryFuseFileSystem(), path = `/${expected.id}.docx`, files = new Map([[path, input]]), original = input.slice();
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
    const baseline = expected.outputs[sync ? "sync" : "command"];
    const tracked = expected.id.includes("tracked");
    // Qualified page paint is independent of the PDF viewer preferences and metadata.
    if (!sync && (tracked || expected.id.endsWith("same"))) {
      assert.ok("paintSha256" in baseline);
      assert.deepEqual(PdfDocument.load(bytes).getPages().map(page => createHash("sha256").update(JSON.stringify({width: page.width, height: page.height, display: page.evaluateDisplayList()})).digest("hex")), baseline.paintSha256);
    }
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, expected.reference.length);
    for (let page = 0; page < pdf.pageCount; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs, wanted = expected.reference[page]!;
      assert.equal(glyphs.map(g => g.unicode).join(""), "office");
      assert.deepEqual(glyphs.map(g => g.unicode), wanted.map(g => g.text));
      for (const [index, glyph] of glyphs.entries()) {
        const recorded = wanted[index]!;
        assert.equal(glyph.fontName.replace("-Regular", ""), recorded.font!.replace("-Regular", ""));
        assert.equal(glyph.fontSize, recorded.size);
        assert.deepEqual(glyph.color, recorded.color);
        assert.ok(Math.abs(pdf.getPage(page).height - glyph.baselineY - recorded.y) < 0.0001);
        // Existing tracked paint positions remain exact preservation controls.
        const x = tracked ? baseline.pages[page]![index]!.x : recorded.x;
        assert.ok(Math.abs(glyph.matrix[4] - x) < 0.0001, `glyph ${index} X`);
      }
    }
  } finally {await fs.destroy();}
});
