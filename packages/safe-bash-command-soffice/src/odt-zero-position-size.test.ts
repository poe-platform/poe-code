import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(position: string, size = 18) {
  const style = (name: string, family: string, value: string, parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties${value ? ` style:text-position="${value}"` : ""}/></style:style>`;
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="${size}pt"/></style:default-style>` +
    style("Named", "paragraph", "-25% 80%") + style("On", "text", position) + style("Normal", "text", "0% 100%", "On");
  const automatic = style("Direct", "paragraph", position) + style("Child", "paragraph", position, "Named") + style("Off", "paragraph", "0% 100%", "Named");
  const body = '<text:p text:style-name="Direct">ABC</text:p><text:p text:style-name="Child">ABC</text:p>' +
    '<text:p>A<text:span text:style-name="On">B</text:span>C</text:p>' +
    '<text:p><text:span text:style-name="On">A<text:span text:style-name="Normal">B</text:span>C</text:span></text:p>' +
    '<text:p text:style-name="Off">ABC</text:p>';
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    return {width: page.width, height: page.height, display: page.evaluateDisplayList()};
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDFs: zero scale uses
// the device's 12pt font; numeric baseline displacement uses the original size.
// LibreOffice core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// vcl/source/outdev/font.cxx, OutputDevice::ImplNewFont defaults zero height to 12pt.
for (const [size, rise] of [[12, 3.45], [18, 5.15], [24, 6.9], [36, 10.35]] as const) {
  for (const offset of [-25, 0, 25]) for (const scale of [0, 100]) {
    test(`ODT ${offset}% ${scale}% preserves independent size and offset at ${size}pt`, async () => {
      const actual = await convert(document(`${offset}% ${scale}%`, size));
      const glyphs = actual.display.glyphs;
      const painted = scale === 0 ? 12 : size;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC".repeat(5));
      assert.deepEqual(glyphs.map(glyph => glyph.fontSize),
        [painted, painted, painted, painted, painted, painted, size, painted, size, painted, size, painted, size, size, size]);
      assert.equal(glyphs[9]!.baselineY, glyphs[11]!.baselineY, "position resumes after the nested reset");
      assert.equal(glyphs[6]!.baselineY, glyphs[8]!.baselineY, "position does not leak out of the span");
      const shift = offset / 25 * rise;
      assert.ok(Math.abs(glyphs[7]!.baselineY - glyphs[6]!.baselineY - shift) < 0.01, "inline offset uses original font height");
      assert.ok(Math.abs(glyphs[9]!.baselineY - glyphs[10]!.baselineY - shift) < 0.01, "nested reset restores original baseline");
      // Native device advances for B are exactly 8, 12, 16 and 24pt.
      assert.ok(Math.abs(glyphs[8]!.matrix[4] - glyphs[7]!.matrix[4] - painted * 2 / 3) < 1e-9, "following text advances by painted size");
      assert.ok(Math.abs(glyphs[11]!.matrix[4] - glyphs[10]!.matrix[4] - size * 0.667) < 0.01, "reset advances by original size");
    });
  }
}

test("ODT file SDK preserves zero-scale positions", async () => {
  const input = document("25% 0%", 24);
  const actual = await convert(input, "file");
  assert.equal(actual.display.glyphs[0]!.fontSize, 12);
  assert.deepEqual(actual, await convert(input));
});

test("ODT asynchronous map SDK preserves zero-scale positions", async () => {
  const input = document("-25% 0%", 24), files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList(), (await convert(input)).display);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`ODT zero scale preserves source and output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    const input = document("25% 0%"), previous = encode("previous PDF");
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel zero-scale conversion");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
