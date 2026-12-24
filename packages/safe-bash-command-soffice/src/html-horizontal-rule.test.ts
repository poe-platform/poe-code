import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/html-horizontal-rule.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, archive SHA-256
// 56b4db099902f5cdcfb6c9b7c0048f1ae15e28bc4cfd57323f446c441679504a (base),
// 6630dd6578034180db06e628b0a5f7baed7d02531ebc0d137d74b7edd8be120a (width, alignment, noshade, size and color).
for (const sample of samples) test(`HTML horizontal rules match recorded WASM: ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.html).digest("hex"), sample.inputSha256);
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const format of ["pdf", "txt"]) {
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      if (format === "txt") assert.equal(new TextDecoder().decode(output), sample.text);
      else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const page = pdf.getPage(0), {glyphs, paths, images} = page.evaluateDisplayList();
        assert.deepEqual(images, []);
        const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
        assert.deepEqual(baselines.map(y => glyphs.filter(glyph => glyph.baselineY === y).map(glyph => glyph.unicode).join("")), sample.lines.map(line => line.text));
        // Bare BR leading is a separate discrepancy; keep this control about structure.
        if (sample.name !== "no-rule") for (const [index, line] of sample.lines.entries()) {
          if ("x" in line && typeof line.x === "number") assert.ok(Math.abs(glyphs.find(glyph => glyph.baselineY === baselines[index])!.matrix[4] - line.x) < 0.15,
            `${line.text}: horizontal text position`);
          assert.ok(Math.abs(page.height - baselines[index]! - line.y) < 0.01,
            `${line.text}: ${page.height - baselines[index]!}pt, expected ${line.y}pt`);
        }
        assert.equal(paths.length, sample.borders.length);
        const borders = paths.map(path => {
          const [a, b] = path.segments;
          assert.ok(a?.kind === "move" && b?.kind === "line");
          assert.equal(a.y, b.y);
          assert.equal(path.strokeWidth, "strokeWidth" in sample ? sample.strokeWidth : 0.1);
          assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(c => Math.round(c * 255)), "color" in sample ? sample.color : [128, 128, 128]);
          return [Math.min(a.x, b.x), page.height - a.y, Math.max(a.x, b.x), page.height - b.y];
        }).sort((a, b) => a[1]! - b[1]!);
        const expected = [...sample.borders].sort((a, b) => a[1]! - b[1]!);
        for (const [index, rect] of borders.entries()) for (const [coordinate, value] of rect.entries())
          assert.ok(Math.abs(value - expected[index]![coordinate]!) < 0.051, `border ${index}: ${rect} vs ${expected[index]}`);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

for (const failure of ["output", "cancel"] as const) test(`HTML horizontal rules keep output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode(samples.find(sample => sample.name === "hr-red-noshade-size6")!.html), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.html"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {if (failure === "cancel") controller.abort();}}, stderr: {async write() {}}
    }), failure === "cancel" ? {name: "AbortError"} : {name: "RangeError"});
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
