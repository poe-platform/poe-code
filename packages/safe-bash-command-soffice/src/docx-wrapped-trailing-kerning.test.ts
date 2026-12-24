import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-wrapped-trailing-kerning/reference.json" with {type: "json"};

// Recorded LibreOffice WASM references retain all raw origins. Negative-tracking
// cases now live in docx-wrapped-tracking.test.ts, which checks both raw origins
// and the completed portion interval instead of preserving the old spacing bug.
// Tagged fitting/disabled-kerning controls live in docx-fitting-first-space and
// docx-tagged-fitting-space; retain their records here for paired comparisons.
for (const sample of reference.filter(sample => sample.tracking >= 0
  && !(sample.taggedPDF && (sample.width === 227 || sample.kern === "0")))) for (const route of ["command", "sync"] as const)
it(`retains preceding kerning at a wrapped gap: ${sample.id} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-wrapped-trailing-kerning/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const original = input.slice(), inputPath = "/" + sample.input;
  const outputPath = "/output/" + sample.input.slice(0, -5) + ".pdf";
  const files = new Map([[inputPath, input]]), fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, inputPath, input);
    const args = ["--headless", "--convert-to", sample.format, "--outdir", "/output", inputPath];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(route === "sync" ? files.get(inputPath) : await readFuseFile(fs, inputPath), original);
    const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
    const before = sample.before.find(record => record.route === route)!;
    // Qualified fitting outputs are separate from the historical before arrays.
    if (sample.width === 227 || sample.kern === "0") {
      assert.equal(createHash("sha256").update(output).digest("hex"),
        ("qualifiedLineBoxOutputSHA256" in sample ? sample.qualifiedLineBoxOutputSHA256?.[route] : undefined)
          ?? ("qualifiedTaggedOutputSHA256" in sample ? sample.qualifiedTaggedOutputSHA256![route]
            : sample.width === 227 ? sample.qualifiedFittingOutputSHA256![route] : before.outputSHA256));
      return;
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, before.pages.length);
    const display = pdf.getPage(0).evaluateDisplayList();
    const glyphs = display.glyphs.map(glyph => ({unicode: glyph.unicode, charCode: glyph.charCode,
      bbox: glyph.bbox, baselineY: glyph.baselineY, advanceWidth: glyph.advanceWidth, matrix: glyph.matrix,
      fontSize: glyph.fontSize, fontName: glyph.fontName, color: glyph.color}));
    assert.equal(glyphs.length, before.pages[0]!.glyphs.length);
    assert.deepEqual(glyphs.map(glyph => glyph.unicode), sample.reference.map(glyph => glyph.unicode));
    for (const [index, glyph] of glyphs.entries()) {
      const prior = before.pages[0]!.glyphs[index]!;
      if (glyph.unicode !== " ") assert.deepEqual(glyph, prior);
      else {
        assert.deepEqual({...glyph, matrix: prior.matrix, bbox: prior.bbox}, prior);
        assert.deepEqual(glyph.matrix.slice(0, 4), prior.matrix.slice(0, 4));
        assert.equal(glyph.matrix[5], prior.matrix[5]);
        assert.ok(Math.abs((glyph.bbox[2]! - glyph.bbox[0]!) - (prior.bbox[2]! - prior.bbox[0]!)) < 0.0001);
        assert.equal(glyph.bbox[1], prior.bbox[1]);
        assert.equal(glyph.bbox[3], prior.bbox[3]);
      }
    }
    // Source hyperlinks remain present; raw reference exports have none, so
    // they do not qualify annotation horizontal bounds. Full arrays are kept.
    assert.deepEqual(display.annotations.map(link => ({uri: link.uri, bottom: link.rect[1], top: link.rect[3]})),
      (("qualifiedLineBoxAnnotations" in sample ? sample.qualifiedLineBoxAnnotations?.[route] : undefined)
        ?? before.pages[0]!.annotations).map(link => ({uri: link.uri, bottom: link.rect[1], top: link.rect[3]})));
    assert.ok(Math.abs(glyphs[1]!.matrix[4]! - sample.reference[1]!.matrix[4]!) < 0.012,
      `first wrapped blank: ${glyphs[1]!.matrix[4]} versus reference ${sample.reference[1]!.matrix[4]}`);
    const disabled = reference.find(row => row.width === sample.width && row.kern === "0"
      && row.taggedPDF === sample.taggedPDF && row.scale === sample.scale && row.tracking === sample.tracking)!;
    for (const index of [1, 2]) {
      const contribution = sample.reference[index]!.matrix[4]! - disabled.reference[index]!.matrix[4]!;
      // Keep the old source spacing error: paired source PDFs use different
      // paint paths when kerning is disabled. Isolate the new contribution
      // against the preserved enabled baseline, allowing at most half a twip
      // where scaled/tracked gaps bypass integer portion completion.
      const actual = glyphs[index]!.matrix[4]! - before.pages[0]!.glyphs[index]!.matrix[4]!;
      const tolerance = sample.scale === 100 && sample.tracking === 0 ? 0.012 : 0.025;
      assert.ok(Math.abs(actual - contribution) < tolerance, `blank ${index} kerning contribution: ${actual} versus ${contribution}`);
    }
  } finally {await fs.destroy();}
});
