import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, type PdfContentNode} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import controls from "./fixtures/docx-sync-whole-gap.json" with {type: "json"};
import cases from "./fixtures/docx-whole-gap-admission/cases.json" with {type: "json"};
import uniform from "./fixtures/docx-whole-gap-admission/uniform.json" with {type: "json"};
import crossed from "./fixtures/docx-whole-gap-admission/crossed.json" with {type: "json"};
import threshold from "./fixtures/docx-sync-whole-gap/threshold.json" with {type: "json"};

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

// Reuse the exact recorded WASM references and historical source records.
// Command exports retain their independently qualified complete PDF bytes.
for (const control of [...controls, ...threshold]) for (const route of ["command", "sync"] as const)
it(`retains fitting spaces in the following portion: ${control.id} (${route})`, async () => {
  const sample = [...cases, ...uniform, ...crossed, ...threshold].find(sample => sample.id === control.id)!;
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
    if (route === "command") {
      assert.equal(createHash("sha256").update(output).digest("hex"), control.commandOutputSHA256);
      return;
    }
    const pdf = PdfDocument.load(output), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, before.pages);
    const glyphs = display.glyphs.map(glyph => ({unicode: glyph.unicode, charCode: glyph.charCode,
      bbox: glyph.bbox, baselineY: glyph.baselineY, advanceWidth: glyph.advanceWidth, matrix: glyph.matrix,
      fontSize: glyph.fontSize, fontName: glyph.fontName, color: glyph.color}));
    assert.deepEqual(glyphs.filter(glyph => glyph.unicode !== " "), before.glyphs.filter(glyph => glyph.unicode !== " "));
    assert.deepEqual(glyphs.map(glyph => ({char: glyph.unicode, color: [glyph.color.r, glyph.color.g, glyph.color.b]})),
      sample.reference.map(glyph => ({char: glyph.char, color: glyph.color})));
    for (const [index, glyph] of glyphs.entries()) if (glyph.unicode === " ") {
      const preceding = glyphs[index - 1]!;
      assert.equal(glyph.fontName, preceding.fontName);
      assert.equal(glyph.fontSize, preceding.fontSize);
      assert.equal(glyph.baselineY, preceding.baselineY);
      assert.deepEqual(glyph.matrix.slice(0, 4), preceding.matrix.slice(0, 4));
      // Existing twip completion checks distinguish the synthetic endpoint;
      // raw recorded origins remain intact and are not claimed equal here.
      assert.equal(Math.round(glyph.matrix[4]! * 20), Math.round(sample.reference[index]!.origin[0]! * 20));
    }
    assert.deepEqual(display.annotations.map(link => ({uri: link.uri, rect: link.rect})), before.annotations);
    assert.deepEqual(tagPaths(page.getContentAst()), before.tags);
    if (control.preserveSync) assert.equal(createHash("sha256").update(output).digest("hex"), before.outputSHA256);
  } finally {await fs.destroy();}
});
