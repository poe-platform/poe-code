import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-empty-note-line-placement/reference.json" with {type: "json"};
import qualification from "./fixtures/docx-empty-note-line-placement/qualification.json" with {type: "json"};

// Saved, integrity-verified Matbee 2.7.2 / LibreOffice WASM 24.8.8 exports.
// Both routes now match the added interior advance. reference.json retains the
// old command 17.5pt / buffered 22pt advances and complete PDF hashes as history.
// Absolute note placement, label size and the empty-versus-X relation still
// differ: preserve those measurements without mistaking old PDF bytes for truth.
for (const route of ["command", "sync"] as const) for (const pair of reference)
it(`uses the authored interior note break height (${pair.variant}, ${route})`, async () => {
  const baselines: number[] = [], referenceBaselines: number[] = [];
  for (const sample of pair.cases) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-empty-note-line-placement/${sample.input}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const referenceName = sample.input.slice(0, -5) + ".wasm.pdf";
    const referenceBytes = await readFile(new URL(`./fixtures/docx-empty-note-line-placement/${referenceName}`, import.meta.url));
    assert.equal(createHash("sha256").update(referenceBytes).digest("hex"),
      qualification.outputs[referenceName as keyof typeof qualification.outputs]);
    const oracle = PdfDocument.load(referenceBytes), wanted = oracle.getPage(0).evaluateDisplayList();
    const original = input.slice(), inputPath = "/" + sample.input;
    const outputPath = "/output/" + sample.input.slice(0, -5) + ".pdf";
    const fs = createMemoryFuseFileSystem(), files = new Map([[inputPath, input]]);
    try {
      await mkdirFusePath(fs, "/output");
      await writeFuseFile(fs, inputPath, input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", inputPath];
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(route === "sync" ? files.get(inputPath) : await readFuseFile(fs, inputPath), original);
      const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      assert.equal(pdf.pageCount, oracle.pageCount);
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [oracle.getPage(0).width, oracle.getPage(0).height]);
      const glyphs = display.glyphs, before = sample.before[route].pages[0]!.glyphs;
      assert.equal(glyphs.length, before.length);
      const text = glyphs.map(g => g.unicode).join("");
      assert.equal(text, wanted.glyphs.map(g => g.unicode).join(""));
      assert.deepEqual(display.paths, sample.before[route].pages[0]!.paths, "separator paint is unchanged");
      assert.equal(display.images.length, 0);
      const after = text.indexOf("After"), note = text.indexOf("Note");
      assert.ok(after >= 0);
      assert.ok(note >= 0);
      for (const [index, glyph] of glyphs.entries()) {
        const old = index >= note ? sample.before.sync.pages[0]!.glyphs[index]! : before[index]!, first = pair.cases[0]!.before[route].pages[0]!.glyphs[index]!;
        const referenceGlyph = wanted.glyphs[index]!, firstReference = pair.cases[0]!.reference[0]!.glyphs[index]!;
        assert.deepEqual([glyph.unicode, glyph.charCode, glyph.fontName, glyph.fontSize, glyph.color, glyph.matrix.slice(0, 4)],
          [old.unicode, old.charCode, old.fontName, old.fontSize, old.color, old.matrix.slice(0, 4)], "glyph identity and paint");
        assert.ok(glyph.outline?.segments.length, "embedded glyph outline survives");
        // PDF evaluation subtracts/accumulates absolute coordinates. Allow only
        // floating-point roundoff at that scale, not a layout tolerance.
        const roundoff = 4 * Number.EPSILON * Math.max(...old.bbox.map(Math.abs));
        assert.ok(Math.abs(glyph.advanceWidth - old.advanceWidth) <= roundoff, "full-precision glyph advance");
        let x = old.matrix[4]!;
        if (index >= note && index < note + 4 || index >= after) {
          const start = index >= after ? after : note;
          // Both renderers now measure the full-precision font before completing
          // note origins in twips; internal advances use the recorded PDF grid.
          x = Number((Math.round(sample.before.sync.pages[0]!.glyphs[start]!.matrix[4]! * 20) / 20 + referenceGlyph.matrix[4]! - wanted.glyphs[start]!.matrix[4]!).toFixed(6));
        }
        // Retained unshaped text keeps full font precision; historical buffered
        // snapshots serialized those origins to six decimal places.
        if (route === "command" && index >= after) x = old.matrix[4]!;
        assert.ok(Math.abs(glyph.matrix[4] - x) <= (route === "command" && index >= after ? 0.00000051 : roundoff), `glyph ${index} horizontal origin: ${glyph.matrix[4]} vs ${x}`);
        const y = first.baselineY + referenceGlyph.baselineY - firstReference.baselineY;
        assert.ok(Math.abs(glyph.baselineY - y) <= roundoff, "reference line advance preserves absolute placement residual");
        for (const edge of [0, 1, 2, 3]) {
          const origin = edge % 2 === 0 ? 4 : 5;
          assert.ok(Math.abs((glyph.bbox[edge]! - glyph.matrix[origin]) - (old.bbox[edge]! - old.matrix[origin]!)) <= roundoff,
            "glyph bounds relative to its origin are unchanged");
        }
      }
      // Navigation was added to the command route after the old snapshots.
      // The body link matches WASM; the note link still follows the larger label.
      const links = display.annotations.map(({rect, uri}) => ({rect, uri}));
      const bodyLink = wanted.annotations.find(link => link.rect[1] <= wanted.glyphs[0]!.baselineY && link.rect[3] >= wanted.glyphs[0]!.baselineY)!;
      assert.deepEqual(links, route === "command"
        ? [{rect: bodyLink.rect, uri: bodyLink.uri}, qualification.commandNoteLink]
        : sample.before.sync.pages[0]!.annotations);
      assert.equal(new Set(glyphs.slice(after, after + 5).map(g => g.baselineY)).size, 1);
      baselines.push(glyphs[after]!.baselineY);
      referenceBaselines.push(wanted.glyphs[after]!.baselineY);
    } finally {await fs.destroy();}
  }
  assert.equal(baselines.length, 2);
  const added = baselines[0]! - baselines[1]!, referenceAdded = referenceBaselines[0]! - referenceBaselines[1]!;
  assert.ok(Math.abs(added - referenceAdded) < 0.0001,
    `added interior blank advance ${added}, reference ${referenceAdded}`);
});
