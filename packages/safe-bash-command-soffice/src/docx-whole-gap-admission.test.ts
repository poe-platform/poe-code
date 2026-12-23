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
    if ("preserveSync" in sample && route === "sync") {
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
    if ("preserveSync" in sample) {
      assert.deepEqual(glyphs.filter(glyph => glyph.unicode !== " "), before.glyphs.filter(glyph => glyph.unicode !== " "));
      assert.ok(glyphs.every(glyph => glyph.fontName === before.glyphs[0]!.fontName && glyph.fontSize === before.glyphs[0]!.fontSize));
      assert.deepEqual(display.annotations.map(link => ({uri: link.uri, rect: link.rect})), before.annotations);
      assert.deepEqual(tagPaths(page.getContentAst()), before.tags);
      if (sample.preserveCommand) assert.equal(createHash("sha256").update(output).digest("hex"), before.outputSHA256);
      else if (sample.format !== "pdf") {
        const blank = glyphs[1]!, preceding = glyphs[0]!;
        assert.equal(blank.baselineY, preceding.baselineY);
        assert.deepEqual(blank.matrix.slice(0, 4), preceding.matrix.slice(0, 4));
        assert.equal(Math.round(blank.matrix[4]! * 20), Math.round(sample.reference[1]!.origin[0]! * 20));
      }
      return;
    }
    if (!sample.changedCommand || route === "sync") {
      assert.equal(createHash("sha256").update(output).digest("hex"), before.outputSHA256);
      return;
    }
    const tagged = sample.format !== "pdf";
    assert.deepEqual(glyphs.filter((_, index) => !tagged || index !== 2), before.glyphs.filter((_, index) => index !== 2));
    if (tagged) {
      const blank = glyphs[2]!, preceding = glyphs[1]!;
      assert.equal(blank.fontName, preceding.fontName);
      assert.equal(blank.fontSize, preceding.fontSize);
      assert.equal(blank.baselineY, preceding.baselineY);
      assert.deepEqual(blank.matrix.slice(0, 4), preceding.matrix.slice(0, 4));
      assert.equal(Math.round(blank.matrix[4]! * 20), Math.round(sample.reference[2]!.origin[0]! * 20));
    }
    // Omitting the blue authored blank reaches the existing red break-selection
    // path, independently qualified against pristine sync, not WASM link geometry.
    const qualifiedAnnotations = sample.before.find(record => record.route === "sync")!.annotations;
    assert.deepEqual(display.annotations.map(link => ({uri: link.uri, rect: link.rect})), qualifiedAnnotations);
    assert.deepEqual(tagPaths(page.getContentAst()), before.tags);
  } finally {await fs.destroy();}
});
