import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, size: number, position = "super 58%") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Child" style:family="text" style:parent-style-name="Super"/><style:style style:name="Normal" style:family="text" style:parent-style-name="Super"><style:text-properties style:text-position="0% 100%"/></style:style></office:automatic-styles><office:body><office:text><text:p>${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="${size}pt"/></style:default-style><style:style style:name="Super" style:family="text"><style:text-properties style:text-position="${position}"/></style:style></office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"];
  let stderr = "";
  const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams}) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
}
for (const route of ["command", "file"] as const) {
  test(`ODT superscript matches recorded WASM size, baseline and advance (${route})`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-superscript/input.odt", import.meta.url))), route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before MARKER AfterAfter");
    assert.ok(pdf.extractText().includes("MARKER"), "superscript stays searchable");
    const before = glyphs[0]!, marker = glyphs.slice(7, 13), following = glyphs[13]!;
    assert.equal(before.fontSize, 12);
    assert.ok(marker.every(g => g.fontSize === 7));
    assert.ok(marker.every(g => Math.abs(g.baselineY - before.baselineY - 4.75) < 0.001));
    assert.equal(following.fontSize, 12);
    assert.equal(following.baselineY, before.baselineY);
    assert.ok(Math.abs(following.matrix[4] - marker[0]!.matrix[4] - 29.75) < 0.3, "advance follows the reduced font");
    assert.ok(Math.abs(before.baselineY - glyphs[19]!.baselineY - 13.8) < 0.001, "next paragraph retains its baseline");
  });
  for (const [size, reduced, rise] of [[12, 7, 4.75], [24, 13.9, 9.45]] as const) {
    test(`ODT inherited superscript restores nested normal scopes at ${size}pt (${route})`, async () => {
      const pdf = await convert(document('A<text:span text:style-name="Child">B<text:span>C</text:span><text:span text:style-name="Normal">D</text:span>E</text:span>F', size), route);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEF");
      for (const glyph of glyphs) {
        const raised = "BCE".includes(glyph.unicode);
        assert.equal(glyph.fontSize, raised ? reduced : size, glyph.unicode);
        assert.ok(Math.abs(glyph.baselineY - glyphs[0]!.baselineY - (raised ? rise : 0)) < 0.001, glyph.unicode);
      }
    });
  }
}
test("ODT superscript honors its authored scale and wraps at the reduced advances", async () => {
  for (const [position, reduced] of [["super", 7], ["super 80%", 9.6]] as const) {
    const pdf = await convert(document('A<text:span text:style-name="Child">2</text:span>B '.repeat(30), 12, position), "command");
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), "A2B".repeat(30));
    assert.ok(new Set(glyphs.filter(g => g.unicode === "A").map(g => g.baselineY)).size > 1);
    assert.ok(glyphs.every(g => g.bbox[0] >= 54 && g.bbox[2] <= 558.01));
    assert.ok(glyphs.filter(g => g.unicode === "2").every(g => g.fontSize === reduced));
  }
});
for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`ODT superscript preserves source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('A<text:span text:style-name="Child">B</text:span>C', 12), previous = encode("previous PDF");
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
  const reason = new Error("cancel ODT superscript");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
  error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
