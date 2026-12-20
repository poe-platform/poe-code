import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import { RetainedPdf } from "./retained-pdf-storage.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const angle = (value: string) => `style:text-rotation-angle="${value}" style:text-rotation-scale="line-height"`;
const style = (name: string, family: string, value = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${value ? angle(value) : ""}/></style:style>`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});
async function convert(input: Uint8Array) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

for (const family of ["Arial", "Times New Roman", "Courier New"])
it(`retains 270-degree direct, inherited, span and reset rotation (${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  const styles = defaults + style("Base", "paragraph", "270") + style("Up", "paragraph", "90");
  const automatic = style("Direct", "paragraph", "270") + style("Child", "paragraph", "", "Base") + style("Span", "text", "270") + style("Reset", "text", "0") + style("Off", "paragraph", "0", "Base") + style("OverUp", "paragraph", "270", "Up") + style("UpReset", "paragraph", "90", "Base");
  const body = '<text:p>Test</text:p><text:p text:style-name="Direct">Test</text:p><text:p text:style-name="Child">Test</text:p><text:p><text:span text:style-name="Span">Test</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Test</text:span></text:p><text:p text:style-name="Off">Test</text:p><text:p text:style-name="Up">Test</text:p><text:p text:style-name="OverUp">Test</text:p><text:p text:style-name="UpReset">Test</text:p>';
  const glyphs = await convert(document(body, styles, automatic));
  assert.equal(glyphs.map(g => g.unicode).join(""), "Test".repeat(9));
  for (const [row, direction] of [0, -1, -1, -1, 0, 0, 1, -1, 1].entries()) {
    const run = glyphs.slice(row * 4, row * 4 + 4);
    for (const glyph of run) {
      assert.deepEqual(glyph.matrix.slice(0, 4), direction ? [0, direction, -direction, 0] : [1, 0, 0, 1]);
      assert.equal(glyph.fontSize, 18);
      assert.deepEqual(glyph.color, glyphs[0]!.color);
      assert.equal(glyph.fontName, glyphs[0]!.fontName);
    }
    if (direction) {
      assert.ok(run.every(g => g.matrix[4] === run[0]!.matrix[4]));
      assert.ok(run.slice(1).every((g, i) => direction * (g.baselineY - run[i]!.baselineY) > 0));
    }
  }
});

it("restores default and named rotation around nested spans and explicit resets", async () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties ${angle("270")}/></style:default-style>` +
    style("Down", "paragraph", "270") + style("Child", "paragraph", "", "Down") + style("Flat", "paragraph", "0", "Down") +
    style("Down", "text", "270") + style("Child", "text", "", "Down") + style("Off", "text", "0", "Down") + style("Up", "text", "90");
  const body = '<text:p text:style-name="Child">A<text:span text:style-name="Off">B<text:span text:style-name="Child">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Up">G</text:span>H</text:p><text:p>I</text:p><text:p text:style-name="Flat">J<text:span text:style-name="Down">K</text:span>L</text:p>';
  const glyphs = await convert(document(body, styles));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJKL");
  for (const glyph of glyphs) assert.deepEqual(glyph.matrix.slice(0, 4), "ACDFHIK".includes(glyph.unicode) ? [0, -1, 1, 0] : glyph.unicode === "G" ? [0, 1, -1, 0] : [1, 0, 0, 1], glyph.unicode);
});

it("reserves the rotated extent while keeping surrounding runs horizontal", async () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>' + style("Down", "text", "270");
  const glyphs = await convert(document('<text:p>Before <text:span text:style-name="Down">Test</text:span> After</text:p><text:p>Next</text:p>', styles));
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before Test AfterNext");
  const before = glyphs.slice(0, 7), target = glyphs.slice(7, 11), after = glyphs.slice(11, 17), next = glyphs.slice(17);
  assert.ok([...before, ...after, ...next].every(g => g.matrix[0] === 1 && g.fontSize === 18));
  assert.ok(target.every(g => g.matrix[1] === -1 && g.fontSize === 18));
  assert.ok(glyphs.every(g => g.color.r === before[0]!.color.r && g.color.g === before[0]!.color.g && g.color.b === before[0]!.color.b));
  assert.equal(before[0]!.baselineY, after[0]!.baselineY);
  assert.ok(Math.max(...before.filter(g => g.unicode !== " ").map(g => g.bbox[2])) < Math.min(...target.map(g => g.bbox[0])));
  assert.ok(Math.max(...target.map(g => g.bbox[2])) <= Math.min(...after.map(g => g.bbox[0])));
  assert.ok(Math.max(...next.map(g => g.bbox[3])) < Math.min(...target.map(g => g.bbox[1])));
});

for (const failure of ["output limit", "cancellation"] as const)
it(`preserves source and destination on rotated ${failure}`, async t => {
  const input = document('<text:p text:style-name="Down">Test</text:p>', style("Down", "paragraph", "270")), original = input.slice();
  const fs = createMemoryFuseFileSystem(), previous = encode("existing PDF"), controller = new AbortController();
  const append = RetainedPdf.prototype.append;
  let painted = false;
  if (failure === "cancellation") t.mock.method(RetainedPdf.prototype, "append", async function(this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.includes("0 -1 1 0")) {painted = true; controller.abort();}
    await append.call(this, value);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({fs, cwd: "/", signal: controller.signal, command: "soffice", env: {},
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    if (failure === "cancellation") assert.ok(painted);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
