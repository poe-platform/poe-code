import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import cases from "./fixtures/docx-paragraph-border-ordinate/cases.json" with {type: "json"};

import widthCases from "./fixtures/docx-paragraph-border-ordinate/width-preservation.json" with {type: "json"};
import widthReference from "./fixtures/docx-paragraph-border-width/reference.json" with {type: "json"};

import centerCases from "./fixtures/docx-paragraph-border-ordinate/integer-width-cases.json" with {type: "json"};

for (const sample of [...cases, ...centerCases]) for (const route of ["command", "sync"] as const)
it(`aligns the paragraph bottom border without moving its text: ${sample.id} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-paragraph-border-ordinate/${sample.input}`, import.meta.url)));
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
      assert.deepEqual(display.glyphs.map(g => ({unicode:g.unicode, charCode:g.charCode, fontName:g.fontName,
        fontSize:g.fontSize, color:g.color, matrix:g.matrix, advanceWidth:g.advanceWidth})), previous.glyphs);
      assert.deepEqual(display.glyphs.map(g => ({char:g.unicode,color:g.color})), reference.glyphs.map(g => ({char:g.unicode,color:g.color})));
      assert.deepEqual(display.annotations.map(a => ({uri:a.uri ?? null,rect:a.rect})), previous.annotations);
      assert.equal(display.paths.length, previous.paths.length);
      for (const [j, painted] of display.paths.entries()) {
        const old = previous.paths[j]!;
        assert.deepEqual([painted.strokeWidth ?? null,painted.strokeAlpha ?? null], [old.strokeWidth,old.strokeAlpha]);
        assert.ok(painted.strokeColor && old.strokeColor);
        for (const channel of ["r", "g", "b"] as const) assert.ok(Math.abs(painted.strokeColor[channel] - old.strokeColor[channel]) < 0.0000005,
          "stroke color retains the recorded six-decimal PDF precision");
        assert.equal(painted.segments.length, old.segments.length);
        // The reference repeats its opaque border. Retain both recorded paths;
        // qualify its geometric right endpoint independently of path direction.
        const ordinate = reference.paths[0]!.segments.find(s => s.kind === "line")!.y!;
        const right = Math.max(...reference.paths[0]!.segments.map(segment => segment.x!));
        const previousRight = Math.max(...old.segments.map(segment => segment.x!));
        for (const [k, segment] of painted.segments.entries()) {
          const prior = old.segments[k]!;
          assert.ok(segment.kind === "move" || segment.kind === "line");
          if (segment.kind !== "move" && segment.kind !== "line") continue;
          assert.deepEqual([segment.kind,segment.x], [prior.kind,prior.x === previousRight ? right : prior.x]);
          if (sample.cohort === "integer-width3") assert.equal(segment.y, ordinate);
          else assert.equal(Math.round(segment.y * 20), Math.round(ordinate * 20));
        }
      }
    }
    if (sample.preserve && route === "command") assert.equal(createHash("sha256").update(output).digest("hex"),
      cases.find(record => record.id === sample.id)?.qualifiedRightOutputSHA256?.[route] ?? before.outputSHA256);
  } finally {await fs.destroy();}
});

for (const sample of widthCases) for (const route of ["command", "sync"] as const)
it(`matches recorded fractional paragraph border width and ordinate with qualified right edge: ${sample.id} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-paragraph-border-ordinate/${sample.input}`, import.meta.url)));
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
    assert.deepEqual(result, before.result, stderr);
    assert.equal(route === "sync" && "stdout" in result ? result.stdout : stdout, before.stdout);
    assert.equal(route === "sync" && "stderr" in result ? result.stderr : stderr, before.stderr);
    assert.deepEqual(route === "sync" ? files.get(path) : await readFuseFile(fs, path), original);
    const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
    // Historical hashes remain in their original fixture; exact OPC members
    // bind these inputs to the separately recorded fractional-width correction.
    const qualification = widthReference.cases.find(record => record.historicalInputSHA256 === sample.inputSHA256)!;
    const recorded = qualification.before.find(record => record.route === route)!;
    const pdf = PdfDocument.load(output), page = pdf.getPage(0), display = page.evaluateDisplayList();
    const previous = recorded.pages[0]!;
    assert.equal(pdf.pageCount, recorded.pages.length);
    assert.deepEqual([page.width, page.height], previous.size);
    assert.equal(display.paths.length, previous.paths.length);
    assert.equal(display.paths[0]!.strokeWidth, qualification.reference.strokeWidth);
    assert.deepEqual(display.paths[0]!.segments, [
      {kind: "move", x: qualification.reference.left, y: qualification.reference.y},
      {kind: "line", x: qualification.reference.right, y: qualification.reference.y}
    ]);
    assert.equal(display.paths[0]!.strokeAlpha, previous.paths[0]!.strokeAlpha);
    const color = display.paths[0]!.strokeColor, oldColor = previous.paths[0]!.strokeColor;
    assert.ok(color && oldColor);
    for (const channel of ["r", "g", "b"] as const) assert.ok(Math.abs(color[channel] - oldColor[channel]) < 0.0000005,
      "stroke color retains the recorded six-decimal PDF precision");
    assert.deepEqual(display.annotations.map(annotation => ({uri: annotation.uri ?? null, rect: annotation.rect})), previous.annotations);
    assert.equal(display.images.length, previous.imageCount);
    assert.equal(display.glyphs.length, previous.glyphs.length);
    for (const [index, glyph] of display.glyphs.entries()) {
      const actual = {unicode: glyph.unicode, charCode: glyph.charCode, fontName: glyph.fontName,
        fontSize: glyph.fontSize, color: glyph.color, matrix: glyph.matrix, advanceWidth: glyph.advanceWidth};
      const old = previous.glyphs[index]!;
      if (index < recorded.followingGlyphStart) assert.deepEqual(actual, old);
      else {
        const {matrix, ...properties} = actual, {matrix: oldMatrix, ...oldProperties} = old;
        assert.deepEqual(properties, oldProperties);
        assert.deepEqual(matrix.slice(0, 5), oldMatrix.slice(0, 5));
        // Native extraction rounds operands before page-top subtraction.
        assert.equal(Math.fround(Math.fround(page.height) - Math.fround(matrix[5]!)), qualification.reference.followingOriginY);
      }
    }
  } finally {await fs.destroy();}
});
