import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Automatic and named character styles split ABCD into A / BC / D. BC is
// a complete drawn portion, although it does not cover the whole word.
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-strike-portions/reference.json", import.meta.url), "utf8")) as {
  name: string;
  glyphs: [string, [number, number], string, number][];
  strokes: [number, number, number, number, number][];
}[];

for (const sample of reference) for (const route of ["command", "sync"] as const)
it(`paints recorded physical strike widths at ODT text portions: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-strike-portions/${sample.name}.odt`, import.meta.url)));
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
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
    for (const [index, glyph] of display.glyphs.entries()) {
      const [character, [x, y], font, size] = sample.glyphs[index]!;
      assert.equal(glyph.unicode, character);
      assert.equal(glyph.fontName, font);
      assert.equal(glyph.fontSize, size);
      assert.ok(Math.abs(page.height - glyph.baselineY - y) < 0.00005);
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.00005, `${character}: ${glyph.matrix[4]}, expected ${x}`);
    }
    assert.equal(display.paths.length, sample.strokes.length);
    for (const [index, path] of display.paths.entries()) {
      const [left, top, right, bottom, thickness] = sample.strokes[index]!;
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(end.x - start.x - (right - left)) < 0.00005, `strike width ${end.x - start.x}, expected ${right - left}`);
      assert.ok(Math.abs(start.x - display.glyphs[1]!.matrix[4]) < 0.00005, "strike retains its glyph origin");
      assert.ok(Math.abs(page.height - start.y - top) < 0.00005);
      assert.ok(Math.abs(page.height - end.y - bottom) < 0.00005);
      assert.equal(path.strokeWidth, thickness);
      assert.deepEqual(path.strokeColor, display.glyphs[1]!.color);
    }
  } finally {await fs.destroy();}
});
