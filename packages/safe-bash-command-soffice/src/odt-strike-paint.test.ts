import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";

async function convert(name: string, route: "command" | "sync", text: string) {
  const fixture = new Uint8Array(await readFile(new URL(`./fixtures/odt-strike-paint/${name}.odt`, import.meta.url)));
  const entries = readZipArchiveEntries(fixture);
  entries.set("content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("content.xml")).replaceAll("xxxx", text)));
  const input = createStoredZipArchive(Object.fromEntries(entries));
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
// xxxx and Times nnnnn are passing length controls; the remaining repeated
// letters expose physical advances lost by Standard-14 or PDF glyph rounding.
// Writer emits each strike relative to the text baseline, not absolute page Y.
for (const sample of [
  {name: "Times-New-Roman-12", font: "LiberationSerif", size: 12, baseline: 726.8, advances: [6, 6, 9.324], widths: [24, 30, 65.3], single: 3.1, double: [3.5, 2.2], thickness: [0.7, 0.4]},
  {name: "Arial-18", font: "LiberationSans", size: 18, baseline: 721.1, advances: [9, 10.008, 14.994], widths: [36, 50, 104.9], single: 4.7, double: [5.3, 3.5], thickness: [1, 0.6]}
]) for (const [textIndex, text] of ["xxxx", "nnnnn", "mmmmmmm"].entries()) for (const route of ["command", "sync"] as const)
it(`paints ODT ${sample.name} ${text} strikes with recorded physical lengths, paint origin and local baseline (${route})`, async () => {
  const plain = await convert(`${sample.name}-xxxx-plain`, route, text);
  assert.equal(plain.paths.length, 0);
  assert.equal(plain.glyphs.map(glyph => glyph.unicode).join(""), text);
  for (const [index, glyph] of plain.glyphs.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - (54.1 + sample.advances[textIndex]! * index)) < 1e-9);
    assert.ok(Math.abs(glyph.baselineY - sample.baseline) < 1e-9);
  }
  for (const [index, kind] of ["single", "double"].entries()) {
    const actual = await convert(`${sample.name}-xxxx-${kind}`, route, text);
    assert.deepEqual(actual.glyphs, plain.glyphs, "strike leaves all glyph paint and advances unchanged");
    const offsets = index === 0 ? [sample.single] : sample.double;
    assert.equal(actual.paths.length, offsets.length);
    for (const [line, path] of actual.paths.entries()) {
      const [start, end] = path.segments, glyph = actual.glyphs[0]!;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.x, 54.1);
      assert.ok(Math.abs(end.x - start.x - sample.widths[textIndex]!) < 1e-9, `strike length ${end.x - start.x}, expected ${sample.widths[textIndex]}`);
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(start.y - glyph.baselineY - offsets[line]!) < 1e-9);
      assert.equal(path.strokeWidth, sample.thickness[index]);
      assert.deepEqual(path.strokeColor, glyph.color);
      assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, glyph.matrix[4], glyph.baselineY]);
    }
  }
});
