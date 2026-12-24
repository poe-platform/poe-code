import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, type PdfContentNode} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import primary from "./fixtures/docx-fitting-first-space/primary.json" with {type: "json"};
import styledComplete from "./fixtures/docx-fitting-first-space/styled-complete.json" with {type: "json"};
import styled from "./fixtures/docx-fitting-first-space/styled.json" with {type: "json"};
import styledBoundary from "./fixtures/docx-fitting-first-space/styled-boundary.json" with {type: "json"};
import singleRun from "./fixtures/docx-fitting-first-space/single-run.json" with {type: "json"};
import prefix from "./fixtures/docx-fitting-first-space/prefix.json" with {type: "json"};
import threshold from "./fixtures/docx-fitting-first-space/threshold.json" with {type: "json"};
import tracking from "./fixtures/docx-wrapped-tracking/reference.json" with {type: "json"};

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

// The raw references retain the tagged-only extra blank and all origin residuals.
// Tagged expectations include the qualified synthetic blank. Existing source
// tag paths remain distinct from the reference exporter’s tag hierarchy.
// Tagged whole-fit and no-fit controls live in docx-tagged-fitting-space.test.ts.
for (const [group, cases] of [["primary", primary], ["threshold", threshold], ["prefix", prefix], ["single-run", singleRun], ["styled", styled], ["styled-boundary", styledBoundary], ["styled-complete", styledComplete]] as const)
for (const sample of cases) for (const route of ["command", "sync"] as const)
it(`paints the first fitting authored space: ${group}/${sample.id} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-fitting-first-space/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const original = input.slice(), inputPath = "/" + sample.inputName;
  const outputPath = "/output/" + sample.inputName.slice(0, -5) + ".pdf";
  const files = new Map([[inputPath, input]]), fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, inputPath, input);
    const args = ["--headless", "--convert-to", sample.format, "--outdir", "/output", inputPath];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    const before = sample.before.find(record => record.route === route)!;
    assert.deepEqual(result, before.result);
    assert.equal(route === "sync" && "stdout" in result ? result.stdout : stdout, before.stdout);
    assert.equal(route === "sync" && "stderr" in result ? result.stderr : stderr, before.stderr);
    assert.deepEqual(route === "sync" ? files.get(inputPath) : await readFuseFile(fs, inputPath), original);
    const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
    // Preserve historical byte guards for untagged whole-fit and no-fit controls.
    const preserve = sample.width === 385 || sample.width === 226 && sample.kern === "0" || "authoredBlankFits" in sample && !sample.authoredBlankFits;
    if (preserve && route === "command") {
      assert.equal(createHash("sha256").update(output).digest("hex"),
        tracking.samples.find(row => row.inputSHA256 === sample.inputSHA256)?.outputSHA256[route]
          ?? ("qualifiedLineBoxOutputSHA256" in sample ? sample.qualifiedLineBoxOutputSHA256?.[route] : undefined)
          ?? before.outputSHA256);
      return;
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, before.pages.length);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    const glyphs = display.glyphs.map(glyph => ({unicode: glyph.unicode, charCode: glyph.charCode,
      bbox: glyph.bbox, baselineY: glyph.baselineY, advanceWidth: glyph.advanceWidth, matrix: glyph.matrix,
      fontSize: glyph.fontSize, fontName: glyph.fontName, color: glyph.color}));
    if (preserve) {
      assert.deepEqual(glyphs, before.pages[0]!.glyphs);
      assert.deepEqual(display.annotations.map(link => ({uri: link.uri, rect: link.rect})),
        before.pages[0]!.annotations.map(link => ({uri: link.uri, rect: [link.rect[0], 684, link.rect[2], 702]})));
      return;
    }
    assert.deepEqual(glyphs.map(glyph => glyph.unicode), (sample.taggedPDF || group === "prefix" || group === "styled-complete") ? sample.reference.map(glyph => glyph.unicode) : ["A", " ", "A"],
      "fitting authored portions precede the unchanged next line");
    assert.deepEqual(glyphs.filter(glyph => glyph.unicode !== " "), before.pages[0]!.glyphs);
    const blank = glyphs[1]!, expected = sample.reference.find(glyph => glyph.unicode === " ")!;
    assert.deepEqual(blank.color, expected.color);
    if (group === "prefix" || group === "styled-complete") {
      assert.deepEqual(glyphs.filter(glyph => glyph.unicode === " ").map(glyph => glyph.color),
        sample.reference.filter(glyph => glyph.unicode === " ").map(glyph => glyph.color));
      // Full second-space origins remain recorded for qualification. Distinct
      // portion completion and a continuous two-space Tj have different raw
      // reference origins; do not prescribe a fixed offset or normalize them.
    }
    assert.equal(blank.charCode, 3);
    assert.equal(blank.fontName, "LiberationSans");
    assert.equal(blank.fontSize, expected.fontSize);
    assert.equal(blank.baselineY, glyphs[0]!.baselineY);
    // Retain the measured sub-twip portion-completion difference, without
    // normalizing raw reference/source coordinates or claiming exact origins.
    assert.ok(Math.abs(blank.matrix[4]! - expected.matrix[4]!) < 0.012,
      `first fitting blank origin: ${blank.matrix[4]} versus reference ${expected.matrix[4]}`);
    assert.deepEqual(display.annotations.map(link => link.uri), "spaceUris" in sample ? sample.spaceUris : sample.firstSpaceUri ? [sample.firstSpaceUri] : []);
    if (sample.taggedPDF) {
      assert.deepEqual(tagPaths(page.getContentAst()), [["P:0"], ["Link:1"], ["P:2"]]);
      assert.deepEqual(display.glyphs.map(glyph => glyph.mcid), [0, 1, 2, 2],
        "the authored linked blank belongs to Link; the synthetic blank and next line belong to P");
    } else assert.deepEqual(tagPaths(page.getContentAst()), before.tags);
  } finally {await fs.destroy();}
});
