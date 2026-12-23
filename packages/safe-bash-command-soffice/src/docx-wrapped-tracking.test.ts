import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, type PdfContentNode} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-wrapped-tracking/reference.json" with {type: "json"};

function tagPaths(nodes: readonly PdfContentNode[], path: string[] = [], found: string[][] = []): string[][] {
  for (const node of nodes) {
    if (node.kind === "marked-content") {
      const current = [...path, `${node.tag}:${node.mcid ?? ""}`];
      found.push(current);
      tagPaths(node.children, current, found);
    } else if (node.kind === "graphics-group") tagPaths(node.ops, path, found);
  }
  return [...new Map(found.map(value => [JSON.stringify(value), value])).values()];
}

for (const sample of [...reference.samples, {...reference.internal, format: "pdf", before: undefined}]) for (const route of ["command", "sync"] as const)
it(`completes wrapped blank tracking at portion boundaries: ${sample.input} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-wrapped-tracking/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const inputPath = "/" + sample.input.split("/").at(-1)!, outputPath = "/output" + inputPath.slice(0, -5) + ".pdf";
  const original = input.slice(), files = new Map([[inputPath, input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, inputPath, input);
    const args = ["--headless", "--convert-to", sample.format, "--outdir", "/output", inputPath];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(route === "sync" ? files.get(inputPath) : await readFuseFile(fs, inputPath), original);
    const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
    const pdf = PdfDocument.load(output), display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.pageCount, sample.reference.pages);
    const glyphs = display.glyphs.map(({unicode, charCode, bbox, baselineY, advanceWidth, matrix, fontSize, fontName, color, mcid}) =>
      ({unicode, charCode, bbox, baselineY, advanceWidth, matrix, fontSize, fontName, color, mcid}));
    assert.deepEqual(glyphs.map(g => g.unicode), sample.reference.glyphs.map(g => g.unicode));
    assert.deepEqual(glyphs.map(g => g.color), sample.reference.glyphs.map(g => g.color));
    for (const [index, glyph] of glyphs.entries()) {
      const expected = sample.reference.glyphs[index]!;
      // Preserve raw coordinates: the separate sub-twip origin residual remains.
      assert.ok(Math.abs(glyph.matrix[4] - expected.matrix[4]!) < 0.012,
        `glyph ${index} origin ${glyph.matrix[4]} versus reference ${expected.matrix[4]}`);
      assert.ok(Math.abs(glyph.baselineY - expected.baselineY) < 0.001);
      assert.equal(glyph.fontSize, expected.fontSize);
    }
    const spaces = glyphs.filter(g => g.unicode === " "), expectedSpaces = sample.reference.glyphs.filter(g => g.unicode === " ");
    const interval = spaces[1]!.matrix[4] - spaces[0]!.matrix[4];
    const expectedInterval = expectedSpaces[1]!.matrix[4]! - expectedSpaces[0]!.matrix[4]!;
    assert.ok(Math.abs(interval - expectedInterval) < 0.012, `blank interval ${interval} versus reference ${expectedInterval}`);
    if (sample.before) {
      const before = sample.before[route];
      for (const [index, glyph] of glyphs.entries()) {
        const prior = before.glyphs[index]!;
        if (glyph.unicode !== " ") assert.deepEqual({...glyph, mcid: prior.mcid}, prior);
        else {
          assert.deepEqual({...glyph, matrix: prior.matrix, bbox: prior.bbox, mcid: prior.mcid}, prior);
          assert.deepEqual(glyph.matrix.slice(0, 4), prior.matrix.slice(0, 4));
          assert.equal(glyph.matrix[5], prior.matrix[5]);
          assert.ok(Math.abs((glyph.bbox[2] - glyph.bbox[0]) - (prior.bbox[2]! - prior.bbox[0]!)) < 0.0001);
        }
      }
      assert.equal(spaces[0]!.matrix[4], before.glyphs[1]!.matrix[4], "incoming A-to-space kerning");
      // Blank-only WASM exports omit links. Preserve source ownership and tags;
      // their horizontal annotation bounds remain separately unqualified.
      assert.deepEqual(display.annotations.map(link => ({uri: link.uri, bottom: link.rect[1], top: link.rect[3]})),
        sample.annotations[route].map(link => ({uri: link.uri, bottom: link.rect[1], top: link.rect[3]})));
      assert.ok(spaces.every(g => g.mcid !== undefined));
      const paths = tagPaths(pdf.getPage(0).getContentAst());
      assert.ok(paths.every(path => path.length === 1));
      assert.ok(spaces.every(glyph => paths.some(path => path[0] === `Link:${glyph.mcid}`)), "authored linked blanks retain Link ownership");
      assert.ok(display.annotations.every(link => link.rect[2] > link.rect[0]));
    } else {
      assert.deepEqual(spaces.map(g => g.color), [{r: 1, g: 0, b: 0}, {r: 1, g: 0, b: 0}]);
      assert.equal(display.annotations.length, 1);
      assert.equal(display.annotations[0]!.uri, "https://example.org/FF0000");
    }
  } finally {await fs.destroy();}
});
