import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, type PdfContentNode} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import cases from "./fixtures/docx-whole-gap-admission/cases.json" with {type: "json"};
import uniform from "./fixtures/docx-whole-gap-admission/uniform.json" with {type: "json"};
import crossed from "./fixtures/docx-whole-gap-admission/crossed.json" with {type: "json"};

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

// Recorded actual LibreOffice WASM references retain authored blue blanks only
// when the whole gap fits. A tagged omitted suffix instead owns a red synthetic blank.
for (const sample of [...cases, ...uniform, ...crossed]) for (const route of ["command", "sync"] as const)
it(`${"preserveSync" in sample && !("qualifiedSyncOutputSHA256" in sample) && route === "sync" ? "preserves pristine sync (reference residuals recorded)" : "fits the whole authored wrap gap"}: ${sample.id} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-whole-gap-admission/${sample.input}`, import.meta.url)));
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
    assert.deepEqual(result, before.result, stderr);
    assert.equal(route === "sync" && "stdout" in result ? result.stdout : stdout, before.stdout);
    assert.equal(route === "sync" && "stderr" in result ? result.stderr : stderr, before.stderr);
    assert.deepEqual(route === "sync" ? files.get(path) : await readFuseFile(fs, path), original);
    const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
    const tagged = sample.format !== "pdf";
    if ("preserveSync" in sample && route === "sync" && !tagged) {
      // Preserve the historical source and actual reference records. Qualified
      // sync corrections have a distinct complete-output guard.
      assert.equal(createHash("sha256").update(output).digest("hex"),
        "qualifiedSyncOutputSHA256" in sample ? sample.qualifiedSyncOutputSHA256 : before.outputSHA256);
      return;
    }
    const pdf = PdfDocument.load(output), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, before.pages);
    const glyphs = display.glyphs.map(glyph => ({unicode: glyph.unicode, charCode: glyph.charCode,
      bbox: glyph.bbox, baselineY: glyph.baselineY, advanceWidth: glyph.advanceWidth, matrix: glyph.matrix,
      fontSize: glyph.fontSize, fontName: glyph.fontName, color: glyph.color}));
    assert.deepEqual(glyphs.map(glyph => ({char: glyph.unicode, color: [glyph.color.r, glyph.color.g, glyph.color.b]})),
      sample.reference.map(glyph => ({char: glyph.char, color: glyph.color})));
    for (const [index, glyph] of glyphs.entries()) {
      const expected = sample.reference[index]!;
      assert.equal(glyph.fontName, expected.font);
      assert.equal(glyph.fontSize, expected.size);
      // Keep the reference's raw coordinates and the known sub-twip portion residual.
      assert.ok(Math.abs(glyph.matrix[4]! - expected.origin[0]!) < 0.05, `glyph ${index} origin`);
      assert.ok(Math.abs(page.height - glyph.baselineY - expected.origin[1]!) < 0.001, `glyph ${index} baseline`);
    }
    if ("preserveSync" in sample) {
      assert.deepEqual(glyphs.filter(glyph => glyph.unicode !== " "), before.glyphs.filter(glyph => glyph.unicode !== " "));
      assert.ok(glyphs.every(glyph => glyph.fontName === before.glyphs[0]!.fontName && glyph.fontSize === before.glyphs[0]!.fontSize));
      assert.deepEqual(display.annotations.map(link => ({uri: link.uri, rect: link.rect})), before.annotations);
      assert.deepEqual(tagPaths(page.getContentAst()), before.tags);
      if (sample.preserveCommand && !tagged) assert.equal(createHash("sha256").update(output).digest("hex"), before.outputSHA256);
      else if (tagged) {
        const blank = glyphs[1]!, preceding = glyphs[0]!;
        assert.equal(blank.baselineY, preceding.baselineY);
        assert.deepEqual(blank.matrix.slice(0, 4), preceding.matrix.slice(0, 4));
        assert.equal(Math.round(blank.matrix[4]! * 20), Math.round(sample.reference[1]!.origin[0]! * 20));
      }
      return;
    }
    if (!sample.changedCommand || route === "sync") {
      assert.deepEqual(glyphs, before.glyphs);
    } else {
      assert.deepEqual(glyphs.filter((_, index) => !tagged || index !== 2), before.glyphs.filter((_, index) => index !== 2));
    }
    if (tagged && sample.changedCommand) {
      const blank = glyphs[2]!, preceding = glyphs[1]!;
      assert.equal(blank.fontName, preceding.fontName);
      assert.equal(blank.fontSize, preceding.fontSize);
      assert.equal(blank.baselineY, preceding.baselineY);
      assert.deepEqual(blank.matrix.slice(0, 4), preceding.matrix.slice(0, 4));
      assert.equal(Math.round(blank.matrix[4]! * 20), Math.round(sample.reference[2]!.origin[0]! * 20));
    }
    // Omitting the blue authored blank reaches the existing red break-selection
    // path, independently qualified against pristine sync, not WASM link geometry.
    const qualifiedAnnotations = (sample.changedCommand
      ? sample.before.find(record => record.route === "sync")! : before).annotations;
    // These fixtures use an 18pt logical line box, independently covered by
    // docx-linked-empty-lines. Preserve the recorded horizontal selections.
    assert.deepEqual(display.annotations.map(link => ({uri: link.uri, rect: link.rect})),
      qualifiedAnnotations.map(link => ({uri: link.uri, rect: [link.rect[0], 684, link.rect[2], 702]})));
    if (tagged) {
      const paths = tagPaths(page.getContentAst());
      assert.ok(paths.every(path => path.length === 1 && ["P", "Link"].includes(path[0]!.split(":")[0]!)));
      assert.ok(paths.some(path => path[0] === `Link:${display.glyphs[1]!.mcid}`), "the authored red blank belongs to its link");
      if (sample.changedCommand) assert.ok(paths.some(path => path[0] === `P:${display.glyphs[2]!.mcid}`), "the synthetic blank belongs to the paragraph");
    } else assert.deepEqual(tagPaths(page.getContentAst()), before.tags);
  } finally {await fs.destroy();}
});
