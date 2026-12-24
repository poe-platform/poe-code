import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import cases from "./fixtures/docx-paragraph-border-right-edge/cases.json" with {type: "json"};
import widthReference from "./fixtures/docx-paragraph-border-width/reference.json" with {type: "json"};

for (const sample of cases) for (const route of ["command", "sync"] as const)
it(`aligns the paragraph border right edge: ${sample.cohort}/${sample.id} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-paragraph-border-right-edge/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const original = input.slice(), path = `/${sample.id}.docx`, outputPath = `/output/${sample.id}.pdf`;
  const args = ["--headless", "--convert-to", sample.format, "--outdir", "/output", path];
  const files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, path, input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    const before = sample.before.find(record => record.route === route)!;
    const qualification = sample.cohort === "fractional"
      ? widthReference.cases.find(record => record.historicalInputSHA256 === sample.inputSHA256) : undefined;
    const qualifiedBefore = qualification?.before.find(record => record.route === route);
    assert.deepEqual(result, before.result, stderr);
    assert.equal(route === "sync" && "stdout" in result ? result.stdout : stdout, before.stdout);
    assert.equal(route === "sync" && "stderr" in result ? result.stderr : stderr, before.stderr);
    assert.deepEqual(route === "sync" ? files.get(path) : await readFuseFile(fs, path), original);
    const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, before.pages.length);
    assert.equal(pdf.pageCount, sample.reference.length);
    for (const [i, previous] of before.pages.entries()) {
      const page = pdf.getPage(i), display = page.evaluateDisplayList(), reference = sample.reference[i]!;
      assert.deepEqual([page.width, page.height], previous.size);
      const glyphs = display.glyphs.map(g => ({unicode: g.unicode, charCode: g.charCode, fontName: g.fontName,
        fontSize: g.fontSize, color: g.color, matrix: g.matrix, advanceWidth: g.advanceWidth}));
      if (!qualification) assert.deepEqual(glyphs, previous.glyphs);
      else {
        assert.ok(qualifiedBefore);
        const oldGlyphs = qualifiedBefore.pages[i]!.glyphs;
        assert.equal(glyphs.length, oldGlyphs.length);
        for (const [index, glyph] of glyphs.entries()) {
          const old = oldGlyphs[index]!;
          if (index < qualifiedBefore.followingGlyphStart) assert.deepEqual(glyph, old);
          else {
            const {matrix, ...properties} = glyph, {matrix: oldMatrix, ...oldProperties} = old;
            assert.deepEqual(properties, oldProperties);
            assert.deepEqual(matrix.slice(0, 5), oldMatrix.slice(0, 5));
            assert.equal(Math.fround(Math.fround(page.height) - Math.fround(matrix[5]!)), qualification.reference.followingOriginY);
          }
        }
      }
      assert.deepEqual(display.glyphs.map(g => ({char: g.unicode, color: g.color})), reference.glyphs.map(g => ({char: g.unicode, color: g.color})));
      assert.deepEqual(display.annotations.map(a => ({uri: a.uri ?? null, rect: a.rect})), previous.annotations);
      assert.equal(display.images.length, previous.imageCount);
      assert.equal(display.paths.length, previous.paths.length);
      for (const [j, painted] of display.paths.entries()) {
        const old = previous.paths[j]!;
        assert.deepEqual([painted.strokeWidth ?? null, painted.strokeAlpha ?? null],
          [qualification ? qualification.reference.strokeWidth : old.strokeWidth, old.strokeAlpha]);
        assert.ok(painted.strokeColor && old.strokeColor);
        for (const channel of ["r", "g", "b"] as const) assert.ok(Math.abs(painted.strokeColor[channel] - old.strokeColor[channel]) < 0.0000005,
          "stroke color retains the recorded six-decimal PDF precision");
        assert.equal(painted.segments.length, old.segments.length);
        // The reference repeats the same opaque border in reverse direction.
        // Qualify the geometric right endpoint, retaining source paint order.
        const right = Math.max(...reference.paths[0]!.segments.map(s => s.x!));
        const oldRight = Math.max(...old.segments.map(s => s.x!));
        for (const [k, segment] of painted.segments.entries()) {
          const prior = old.segments[k]!;
          assert.ok(segment.kind === "move" || segment.kind === "line");
          if (segment.kind !== "move" && segment.kind !== "line") continue;
          assert.deepEqual([segment.kind, segment.y], [prior.kind, qualification ? qualification.reference.y : prior.y]);
          assert.equal(segment.x, prior.x === oldRight ? right : prior.x);
        }
      }
    }
    if (sample.preserve && route === "command") assert.equal(createHash("sha256").update(output).digest("hex"), before.outputSHA256);
  } finally {await fs.destroy();}
});
