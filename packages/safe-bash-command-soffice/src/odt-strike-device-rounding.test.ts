import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-strike-device-rounding/reference.json", import.meta.url), "utf8")) as {
  family: string;
  form: string;
  text: string;
  glyphs: [string, [number, number], string, number][];
  stroke: [number, number, number, number, number];
}[];

const encode = (value: string) => new TextEncoder().encode(value);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const strike = 'style:text-line-through-style="solid" style:text-line-through-type="single"';

for (const sample of reference) for (const route of ["command", "sync"] as const)
it(`rounds recorded ODT physical strike widths: ${sample.family} ${sample.form} ${sample.text} (${route})`, async () => {
  const whole = sample.form === "whole";
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text><text:p>${whole ? sample.text : `A<text:span text:style-name="Mark">${sample.text}</text:span>Z`}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="${sample.family}" fo:font-size="18pt" fo:color="#3466A3" ${whole ? strike : ""}/></style:default-style><style:style style:name="Mark" style:family="text"><style:text-properties ${strike}/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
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
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), sample.glyphs.map(glyph => glyph[0]).join(""));
    assert.equal(display.glyphs.length, sample.glyphs.length);
    for (const [index, glyph] of display.glyphs.entries()) {
      const [character, [x, y], font, size] = sample.glyphs[index]!;
      assert.equal(glyph.unicode, character);
      assert.equal(glyph.fontName, font);
      assert.equal(glyph.fontSize, size);
      for (const [channel, value] of Object.entries({r: 52 / 255, g: 102 / 255, b: 163 / 255}))
        assert.ok(Math.abs(glyph.color[channel as "r" | "g" | "b"] - value) < 0.000001);
      assert.ok(Math.abs(page.height - glyph.baselineY - y) < 0.00005);
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.00005, `${character}: ${glyph.matrix[4]}, expected ${x}`);
    }
    assert.equal(display.paths.length, 1);
    for (const path of display.paths) {
      const [left, top, right, bottom, thickness] = sample.stroke;
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(end.x - start.x - (right - left)) < 0.00005, `strike width ${end.x - start.x}, expected ${right - left}`);
      assert.ok(Math.abs(start.x - left) < 0.00005, "strike retains its glyph origin");
      assert.ok(Math.abs(page.height - start.y - top) < 0.00005);
      assert.ok(Math.abs(page.height - end.y - bottom) < 0.00005);
      assert.ok(Math.abs(path.strokeWidth! - thickness) < 0.00005);
      assert.deepEqual(path.strokeColor, display.glyphs[whole ? 0 : 1]!.color);
    }
  } finally {await fs.destroy();}
});
