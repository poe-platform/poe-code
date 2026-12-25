import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/odt-body-origin/metrics.json" with {type: "json"};

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-body-origin/${name}`, import.meta.url)));
for (const route of ["file", "async", "command"] as const)
for (const sample of route === "file" ? measurements : measurements.slice(0, 1))
it(`paints the recorded ODT LTR glyph origin: ${sample.name} (${route})`, async () => {
  const input = await fixture(sample.name), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    let stderr = "";
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, ...streams})
      : await createSofficeCommand().execute({...context, ...streams, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const pdf = PdfDocument.load(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {glyphs, paths, images} = page.evaluateDisplayList();
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.length, sample.glyphs.length);
    assert.equal(paths.length, 0); assert.equal(images.length, 0);
    for (const [index, expected] of sample.glyphs.entries()) {
      const glyph = glyphs[index]!;
      assert.equal(glyph.unicode, expected[0]);
      assert.equal(glyph.fontName.replaceAll("BoldItalic", "BoldItali"), expected[1]);
      assert.equal(glyph.fontSize, expected[2]);
      assert.ok(Math.abs(glyph.matrix[4] - Number(expected[3])) < 0.0001, `${index}: x=${glyph.matrix[4]}, expected ${expected[3]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - Number(expected[4])) < 0.0001, "baseline stays unchanged");
    }
  } finally { await fs.destroy(); }
});

// Preservation controls retain the legacy frame/table layout and image placement.
// Arial body glyphs and table-relative advances were independently qualified with
// LibreOfficeDev 24.8.8 (converter 2.7.2); these are not full-format parity records.
// The async ODP adapter uses the authored 12.5pt size and its existing frame layout.
const controls = JSON.parse(await readFile(new URL("./fixtures/odt-body-origin/controls.json", import.meta.url), "utf8")) as {
  name: string; shift: number; pages: number; width: number; height: number;
  glyphs: [string, string, number, number, number, number][];
  paths: unknown[]; images: unknown[];
}[];
for (const sample of controls) it(`preserves page layout and non-glyph paint: ${sample.name}`, async () => {
  const input = await fixture(sample.name), original = input.slice();
  const files = new Map([[`/${sample.name}`, input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", `/${sample.name}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get(`/${sample.name}`), original);
  const pdf = PdfDocument.load(files.get(`/${sample.name.slice(0, -4)}.pdf`)!);
  assert.equal(pdf.pageCount, sample.pages);
  const page = pdf.getPage(0), actual = page.evaluateDisplayList();
  assert.equal(page.width, sample.width); assert.equal(page.height, sample.height);
  assert.equal(actual.glyphs.length, sample.glyphs.length);
  for (const [index, expected] of sample.glyphs.entries()) {
    const glyph = actual.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize],
      [expected[0], expected[1], expected[2]], `glyph ${index} layout and font`);
    assert.ok(Math.abs(glyph.baselineY - expected[4]) < 0.000000001, `glyph ${index} baseline`);
    assert.ok(Math.abs(glyph.advanceWidth - expected[5]) < 0.000001, `glyph ${index} advance`);
    assert.ok(Math.abs(glyph.matrix[4] - expected[3] - sample.shift) < 0.000001, `glyph ${index} paint X`);
  }
  assert.equal(JSON.stringify(actual.paths), JSON.stringify(sample.paths), "all recorded decoration and background operators remain exact");
  assert.equal(JSON.stringify(actual.images.map(image => ({matrix: image.matrix, width: image.width, height: image.height}))), JSON.stringify(sample.images));
});
