import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, type PdfContentNode} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import cases from "./fixtures/docx-tagged-fitting-space/cases.json" with {type: "json"};
import negativeBoundary from "./fixtures/docx-tagged-fitting-space/negative-boundary.json" with {type: "json"};
import wholeBoundary from "./fixtures/docx-tagged-fitting-space/whole-boundary.json" with {type: "json"};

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

// Actual @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Raw reference origins remain
// recorded separately from the unchanged source glyph and annotation geometry.
for (const sample of [...cases, ...negativeBoundary, ...wholeBoundary]) for (const route of ["command", "sync"] as const)
it(`retains only the tagged synthetic wrap blank: ${sample.group}/${sample.id} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-tagged-fitting-space/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const original = input.slice(), path = "/" + sample.inputName, outputPath = "/output/" + sample.inputName.slice(0, -5) + ".pdf";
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
    assert.deepEqual(result, before.result);
    assert.equal(route === "sync" && "stdout" in result ? result.stdout : stdout, before.stdout);
    assert.equal(route === "sync" && "stderr" in result ? result.stderr : stderr, before.stderr);
    assert.deepEqual(route === "sync" ? files.get(path) : await readFuseFile(fs, path), original);
    const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
    // Untagged exports retain paint; tagged exports add Link ownership.
    const preserve = sample.syntheticIndex === null || "preserveRoutes" in sample && Array.isArray(sample.preserveRoutes) && sample.preserveRoutes.includes(route);
    const pdf = PdfDocument.load(output), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, before.pages);
    const glyphs = display.glyphs.map(glyph => ({unicode: glyph.unicode, charCode: glyph.charCode,
      bbox: glyph.bbox, baselineY: glyph.baselineY, advanceWidth: glyph.advanceWidth, matrix: glyph.matrix,
      fontSize: glyph.fontSize, fontName: glyph.fontName, color: glyph.color}));
    if (preserve && !sample.taggedPDF) {
      if (route === "command" && "qualifiedCommandOutputSHA256" in sample) {
        // Qualified whole-gap controls use the recorded reference after dropping the extra blank.
        assert.deepEqual(glyphs.map(glyph => glyph.unicode), sample.reference.map(glyph => glyph.char));
        for (const [index, glyph] of glyphs.entries()) {
          const expected: (typeof sample.reference)[number] = sample.reference[index]!;
          assert.equal(glyph.fontName, expected.font);
          assert.equal(glyph.fontSize, expected.size);
          assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], expected.color);
          assert.ok(Math.abs(glyph.matrix[4] - expected.origin[0]!) < 0.05);
          assert.ok(Math.abs(page.height - glyph.baselineY - expected.origin[1]!) < 0.001);
        }
      } else assert.deepEqual(glyphs, before.glyphs);
      return;
    }
    assert.equal(sample.taggedPDF, true);
    let controlAnnotations: {uri: string | undefined; rect: readonly number[]}[] | undefined;
    if (preserve) {
      const plainArgs = [...args]; plainArgs[2] = "pdf";
      const control = route === "sync" ? runSofficeCliSync(plainArgs, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(plainArgs), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(control.exitCode, 0);
      const plain = PdfDocument.load(route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath)).getPage(0).evaluateDisplayList();
      if (sample.syntheticIndex === null) assert.deepEqual(glyphs, plain.glyphs.map(({unicode, charCode, bbox, baselineY, advanceWidth, matrix, fontSize, fontName, color}) =>
        ({unicode, charCode, bbox, baselineY, advanceWidth, matrix, fontSize, fontName, color})));
      controlAnnotations = plain.annotations.map(link => ({uri: link.uri, rect: link.rect}));
    }
    if (!preserve || sample.syntheticIndex !== null) {
      assert.deepEqual(glyphs.map(glyph => glyph.unicode), sample.reference.map(glyph => glyph.char));
      const index = sample.syntheticIndex!, blank = glyphs[index]!, expected = sample.reference[index]!;
      assert.deepEqual([...glyphs.slice(0, index), ...glyphs.slice(index + 1)],
        preserve ? [...before.glyphs.slice(0, index), ...before.glyphs.slice(index + 1)] : before.glyphs);
      assert.equal(blank.unicode, " ");
      assert.deepEqual([blank.color.r, blank.color.g, blank.color.b], expected.color);
      assert.equal(blank.fontName, glyphs[index - 1]!.fontName);
      assert.equal(blank.fontSize, glyphs[index - 1]!.fontSize);
      assert.equal(blank.baselineY, glyphs[index - 1]!.baselineY);
      assert.deepEqual(blank.matrix.slice(0, 4), glyphs[index - 1]!.matrix.slice(0, 4));
      // Synthetic placement completes the retained physical portion in twips.
      // This comparison does not qualify the other glyphs' raw origin residuals.
      assert.equal(Math.round(blank.matrix[4]! * 20), Math.round(expected.origin[0]! * 20));
      assert.ok(tagPaths(page.getContentAst()).some(path => path.at(-1) === `P:${display.glyphs[index]!.mcid}`),
        "the synthetic blank belongs to its paragraph, outside authored links");
    }
    assert.deepEqual(display.annotations.map(link => ({uri: link.uri, rect: link.rect})),
      controlAnnotations ?? ("qualifiedLineBoxAnnotations" in sample ? sample.qualifiedLineBoxAnnotations?.[route] : undefined)
        ?? before.annotations.map(link => ({uri: link.uri, rect: link.rect})));
    assert.ok(tagPaths(page.getContentAst()).every(path => path.length === 1 && ["P", "Link"].includes(path[0]!.split(":")[0]!)));
  } finally {await fs.destroy();}
});
