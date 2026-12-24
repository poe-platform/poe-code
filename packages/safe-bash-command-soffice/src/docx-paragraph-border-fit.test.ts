import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import cases from "./fixtures/docx-paragraph-border-fit/cases.json" with {type: "json"};

for (const sample of cases) for (const route of ["command", "sync"] as const)
it(`fits the painted paragraph border at the page boundary: ${sample.id} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-paragraph-border-fit/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const original = input.slice(), path = "/" + sample.input, outputPath = "/output/" + sample.input.slice(0, -5) + ".pdf";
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
    assert.equal(pdf.pageCount, sample.reference.length);
    const pages = Array.from({length: pdf.pageCount}, (_,i) => pdf.getPage(i).evaluateDisplayList());
    assert.deepEqual(pages.map(p => p.glyphs.map(g => g.unicode).join("")),
      sample.reference.map(p => p.glyphs.map(g => g.unicode).join("")));
    if (sample.preserve && route === "command") {
      assert.equal(createHash("sha256").update(output).digest("hex"),
        "qualifiedRightOutputSHA256" in sample ? sample.qualifiedRightOutputSHA256![route] :
        "qualifiedOrdinateOutputSHA256" in sample ? sample.qualifiedOrdinateOutputSHA256![route] : before.outputSHA256);
      return;
    }
    if (sample.preserve) {
      for (const [i, page] of pages.entries()) {
        const previous = before.pages[i]!, reference = sample.reference[i]!;
        assert.deepEqual(page.glyphs.map(g => ({unicode:g.unicode, charCode:g.charCode, fontName:g.fontName,
          fontSize:g.fontSize, color:g.color, matrix:g.matrix, advanceWidth:g.advanceWidth})), previous.glyphs);
        assert.deepEqual(page.annotations.map(a => ({uri:a.uri,rect:a.rect})), previous.annotations);
        assert.equal(page.paths.length, previous.paths.length);
        for (const [j, painted] of page.paths.entries()) {
          const old = previous.paths[j]!;
          assert.deepEqual([painted.strokeWidth, painted.strokeAlpha], [old.strokeWidth, old.strokeAlpha]);
          assert.ok(painted.strokeColor && old.strokeColor);
          for (const channel of ["r", "g", "b"] as const) assert.ok(Math.abs(painted.strokeColor[channel] - old.strokeColor[channel]) < 0.0000005,
            "stroke color retains the recorded six-decimal PDF precision");
          assert.equal(painted.segments.length, old.segments.length);
          const oldRight = Math.max(...old.segments.map(segment => segment.x!));
          const right = Math.max(...reference.paths[0]!.segments.map(segment => segment.x!));
          const ordinate = reference.paths[0]!.segments.find(segment => segment.kind === "line")!.y!;
          for (const [k, segment] of painted.segments.entries()) {
            const prior = old.segments[k]!;
            assert.ok(segment.kind === "move" || segment.kind === "line");
            assert.deepEqual([segment.kind, segment.x], [prior.kind,
              "qualifiedRightOutputSHA256" in sample && prior.x === oldRight ? right : prior.x]);
            if ("qualifiedOrdinateOutputSHA256" in sample) assert.equal(Math.round(segment.y * 20), Math.round(ordinate * 20));
            else assert.equal(segment.y, prior.y);
          }
        }
      }
      return;
    }
    const glyphs = pages.flatMap(p => p.glyphs), oldGlyphs = before.pages.flatMap(p => p.glyphs);
    assert.deepEqual(glyphs.map(g => ({unicode:g.unicode, charCode:g.charCode, fontName:g.fontName, fontSize:g.fontSize,
      color:g.color, linear:g.matrix.slice(0,4), advanceWidth:g.advanceWidth})),
    oldGlyphs.map(g => ({unicode:g.unicode, charCode:g.charCode, fontName:g.fontName, fontSize:g.fontSize,
      color:g.color, linear:g.matrix.slice(0,4), advanceWidth:g.advanceWidth})));
    for (const [i,page] of pages.entries()) {
      const reference = sample.reference[i]!;
      assert.deepEqual(page.glyphs.map(g => ({char:g.unicode,color:g.color})), reference.glyphs.map(g => ({char:g.unicode,color:g.color})));
      for (const [j,glyph] of page.glyphs.entries()) {
        // Complete both recorded origins to the existing authored twip grid.
        // Raw reference coordinates are retained; this is not exact-origin parity.
        assert.deepEqual(glyph.matrix.slice(4).map(v => Math.round(v * 20)), reference.glyphs[j]!.matrix.slice(4).map(v => Math.round(v * 20)));
      }
      assert.deepEqual(page.annotations.map(a => ({uri:a.uri,rect:a.rect})), before.pages[i]!.annotations);
    }
    assert.equal(pages[0]!.paths.length, 1);
    assert.equal(pages[1]!.paths.length, 0);
    const pathBefore = before.pages[1]!.paths[0]!, painted = pages[0]!.paths[0]!;
    assert.deepEqual([painted.strokeColor, painted.strokeWidth, painted.strokeAlpha],
      [pathBefore.strokeColor, pathBefore.strokeWidth, pathBefore.strokeAlpha]);
    const referenceOrdinate = sample.reference[0]!.paths[0]!.segments.find(s => s.kind === "line")!.y!;
    const referenceRight = Math.max(...sample.reference[0]!.paths[0]!.segments.map(segment => segment.x!));
    const previousRight = Math.max(...pathBefore.segments.map(segment => segment.x!));
    for (const [i,segment] of painted.segments.entries()) {
      const previous = pathBefore.segments[i]!;
      assert.ok((segment.kind === "move" || segment.kind === "line") && (previous.kind === "move" || previous.kind === "line"));
      if (!(segment.kind === "move" || segment.kind === "line") || !(previous.kind === "move" || previous.kind === "line")) continue;
      assert.equal(segment.kind, previous.kind);
      assert.equal(segment.x, previous.x === previousRight ? referenceRight : previous.x);
      // Qualify the border center from the retained reference after page fitting.
      assert.equal(Math.round(segment.y * 20), Math.round(referenceOrdinate * 20));
    }
  } finally {await fs.destroy();}
});
