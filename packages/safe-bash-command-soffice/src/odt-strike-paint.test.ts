import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";

async function convert(name: string, route: "command" | "sync") {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-strike-paint/${name}.odt`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(route === "sync" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)).sort(), ["/input.odt", "/input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page.evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// xxxx has exact advances: it isolates paint origin from strike width fitting.
// Writer emits each strike relative to the text baseline, not absolute page Y.
for (const sample of [
  {name: "Times-New-Roman-12", font: "LiberationSerif", size: 12, baseline: 726.8, advance: 6, single: 3.1, double: [3.5, 2.2], thickness: [0.7, 0.4]},
  {name: "Arial-18", font: "LiberationSans", size: 18, baseline: 721.1, advance: 9, single: 4.7, double: [5.3, 3.5], thickness: [1, 0.6]}
]) for (const route of ["command", "sync"] as const)
it(`paints ODT ${sample.name} strikes at the recorded text origin and local baseline (${route})`, async () => {
  const plain = await convert(`${sample.name}-xxxx-plain`, route);
  assert.equal(plain.paths.length, 0);
  assert.equal(plain.glyphs.map(glyph => glyph.unicode).join(""), "xxxx");
  for (const [index, glyph] of plain.glyphs.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.equal(glyph.matrix[4], 54.1 + sample.advance * index);
    assert.ok(Math.abs(glyph.baselineY - sample.baseline) < 1e-9);
  }
  for (const [index, kind] of ["single", "double"].entries()) {
    const actual = await convert(`${sample.name}-xxxx-${kind}`, route);
    assert.deepEqual(actual.glyphs, plain.glyphs, "strike leaves all glyph paint and advances unchanged");
    const offsets = index === 0 ? [sample.single] : sample.double;
    assert.equal(actual.paths.length, offsets.length);
    for (const [line, path] of actual.paths.entries()) {
      const [start, end] = path.segments, glyph = actual.glyphs[0]!;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.x, 54.1);
      assert.equal(end.x, 54.1 + sample.advance * 4);
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(start.y - glyph.baselineY - offsets[line]!) < 1e-9);
      assert.equal(path.strokeWidth, sample.thickness[index]);
      assert.deepEqual(path.strokeColor, glyph.color);
      assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, glyph.matrix[4], glyph.baselineY]);
    }
  }
});
