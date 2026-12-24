import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-nested-metrics/reference.json" with {type: "json"};

// Actual LibreOffice WASM 24.8.8, Matbee 2.7.2. Horizontal geometry
// remains the existing control; nested paragraphs use measured font baselines.
for (const sync of [false, true]) for (const expected of reference)
it(`uses measured nested-cell paragraph metrics (${expected.id}, sync ${sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-nested-metrics/${expected.id}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const original = input.slice(), fs = createMemoryFuseFileSystem(), path = `/${expected.id}.docx`, files = new Map([[path, input]]);
  try {
    await writeFuseFile(fs, path, input);
    const args = ["--headless", "--convert-to", "pdf", path]; let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, path), original);
    const bytes = sync ? files.get(`/${expected.id}.pdf`)! : await readFuseFile(fs, `/${expected.id}.pdf`);
    const baseline = expected.outputs[sync ? "sync" : "command"];
    if (expected.id.endsWith("flat")) assert.deepEqual(PdfDocument.load(bytes).getPages().map(page => createHash("sha256").update(JSON.stringify({width: page.width, height: page.height, display: page.evaluateDisplayList()})).digest("hex")), baseline.paintSha256);
    const pdf = PdfDocument.load(bytes); assert.equal(pdf.pageCount, expected.reference.length);
    for (let p = 0; p < pdf.pageCount; p++) {
      const page = pdf.getPage(p), glyphs = page.evaluateDisplayList().glyphs, wanted = expected.reference[p]!;
      assert.equal(glyphs.map(g => g.unicode).join(""), wanted.map(g => g.text).join(""));
      assert.deepEqual(glyphs.map(g => g.unicode), wanted.map(g => g.text));
      for (const [i, glyph] of glyphs.entries()) {
        assert.equal(glyph.fontName.replace("-Regular", ""), wanted[i]!.font);
        assert.equal(glyph.fontSize, wanted[i]!.size); assert.deepEqual(glyph.color, wanted[i]!.color);
        assert.ok(Math.abs(glyph.matrix[4] - baseline.pages[p]![i]!.x) < 0.0001, `glyph ${i} preserved X`);
        assert.ok(Math.abs(page.height - glyph.baselineY - wanted[i]!.y) < 0.0001, `glyph ${i}: Y=${page.height - glyph.baselineY}, expected ${wanted[i]!.y}`);
      }
    }
  } finally {await fs.destroy();}
});
