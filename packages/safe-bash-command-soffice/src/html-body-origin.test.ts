import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/html-body-origin.json" with {type: "json"};
import controls from "./fixtures/html-body-origin-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with Liberation Mono.
// Glyph coordinates are rounded to 0.001pt from the reference PDF's float32
// measurements (maximum rounding residual 0.000123pt). No live oracle is used.
for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of route === "sync" ? samples : samples.slice(0, 1))
test(`HTML body paint matches recorded Writer glyphs: ${sample.name} (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html), original = input.slice();
  const extension = route === "async" ? "htm" : "html";
  const inputPath = `/input.${extension}`, files = new Map([[inputPath, input]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", inputPath];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
  try {
    await writeFuseFile(fs, inputPath, input);
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get(inputPath), original);
    assert.deepEqual(await readFuseFile(fs, inputPath), original);
    if (route === "file" || route === "command") {
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [inputPath.slice(1), "output"]);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    }
    const pdf = PdfDocument.load(route === "file" || route === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {glyphs, paths, images} = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.deepEqual(paths, []);
    assert.deepEqual(images, []);
    assert.equal(glyphs.length, sample.glyphs.length);
    for (const [index, expected] of sample.glyphs.entries()) {
      const glyph = glyphs[index]!;
      assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize], expected.slice(0, 3));
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(glyph.matrix[4] - Number(expected[3])) < 0.000001, `glyph ${index}: X ${glyph.matrix[4]}, expected ${expected[3]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - Number(expected[4])) < 0.000001, `glyph ${index}: unchanged baseline`);
    }
  } finally {await fs.destroy();}
});

// Pre-correction preservation records, not reference parity claims. Glyph paint
// moves independently of layout, wrapping, decorations, images and other formats.
for (const sample of controls) test(`HTML origin preserves layout and drawings: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.input), original = input.slice();
  const files = new Map([[`/${sample.name}`, input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", `/${sample.name}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get(`/${sample.name}`), original);
  const pdf = PdfDocument.load(files.get(`/${sample.name.split(".")[0]}.pdf`)!);
  assert.equal(pdf.pageCount, sample.pages);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [sample.width, sample.height]);
  assert.equal(display.glyphs.length, sample.glyphs.length);
  for (const [index, expected] of sample.glyphs.entries()) {
    const glyph = display.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.baselineY, Number(glyph.advanceWidth.toFixed(6)), glyph.color],
      [expected[0], expected[1], expected[2], expected[4], expected[5], expected[6]]);
    assert.ok(Math.abs(glyph.matrix[4] - Number(expected[3]) - sample.shift) < 0.000001, `glyph ${index}: paint X`);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(display.paths)), sample.paths);
  assert.deepEqual(display.images.map(image => ({matrix: image.matrix, width: image.width, height: image.height})), sample.images);
});
