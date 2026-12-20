import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (footer: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles><office:master-styles><style:master-page style:name="Standard"><style:footer>${footer}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    return {footer: glyphs.filter(g => g.baselineY < 100), body: glyphs.filter(g => g.baselineY >= 100)};
  } finally {await fs.destroy();}
}

{
  for (const [name, font] of [["italic", "LiberationSans-Italic"], ["arial12", "LiberationSans"]] as const) it(`preserves supplied ${name} footer at 12pt (command)`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-italic/odt-footer-${name}.odt`, import.meta.url)));
    const {footer, body} = await convert(input, "command");
    assert.equal(footer.map(g => g.unicode).join(""), "FOOTER marker");
    assert.ok(footer.every(g => g.fontName === font && g.fontSize === 12));
    assert.equal(body.map(g => g.unicode).join(""), "BODY marker");
    assert.ok(body.every(g => g.fontName === "LiberationSans" && g.fontSize === 11));
  });

  it(`restores nested italic on/off without changing bold, family or size (command)`, async () => {
    const input = document('<text:p text:style-name="Child">A<text:span text:style-name="Normal">B<text:span text:style-name="SpanChild">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Normal"/>G<text:span text:style-name="Light">H</text:span>I</text:p><text:p text:style-name="Reset">J</text:p><text:p>K</text:p>',
      style("Parent", "paragraph", 'fo:font-style="italic" fo:font-weight="bold" fo:font-size="16pt" fo:font-family="Times New Roman"') +
      style("Parent", "text", 'fo:font-style="normal"') + style("Child", "paragraph", "", "Parent") +
      style("Normal", "text", 'fo:font-style="normal" fo:font-size="9pt" fo:font-family="Courier New"') +
      style("SpanParent", "text", 'fo:font-style="italic"') + style("SpanChild", "text", "", "SpanParent") +
      style("Light", "text", 'fo:font-weight="normal"') + style("Reset", "paragraph", 'fo:font-style="normal"', "Parent"));
    const {footer, body} = await convert(input, "command");
    const expected = [["A", "LiberationSerif-BoldItalic", 16], ["B", "LiberationMono-Bold", 9], ["CD", "LiberationMono-BoldItalic", 9], ["E", "LiberationMono-Bold", 9], ["FG", "LiberationSerif-BoldItalic", 16], ["H", "LiberationSerif-Italic", 16], ["I", "LiberationSerif-BoldItalic", 16], ["J", "LiberationSerif-Bold", 16], ["K", "LiberationSerif", 12]] as const;
    const expectedGlyphs = expected.flatMap(([text, font, size]) => Array.from(text, c => [c, font, size] as const));
    assert.deepEqual(footer.map(g => [g.unicode, g.fontName, g.fontSize]), expectedGlyphs);
    assert.ok(footer.slice(0, 9).every(g => g.baselineY === footer[0]!.baselineY));
    assert.ok(body.every(g => g.fontName === "Helvetica" && g.fontSize === 11));
    let offset = 0, x = footer[0]!.matrix[4];
    for (const [text, font, size] of expected.slice(0, 7)) {
      assert.ok(Math.abs(footer[offset]!.matrix[4] - x) < 0.002, "font changes retain their layout anchors");
      const layoutFont = font.startsWith("LiberationMono") ? "Courier" : font === "LiberationSerif-Italic" ? "Times-Italic" : "Times-BoldItalic";
      x += measureStandard14TextWidth(text, layoutFont, size);
      offset += text.length;
    }
  });

  it(`inherits default italic and measures wrapping with italic serif metrics (command)`, async () => {
    const input = document(`<text:p>${"a".repeat(100)}</text:p><text:p text:style-name="Reset">Z</text:p>`,
      '<style:default-style style:family="paragraph"><style:text-properties fo:font-style="italic" fo:font-family="Times New Roman" fo:font-size="12pt"/></style:default-style>' + style("Reset", "paragraph", 'fo:font-style="normal"'));
    const {footer} = await convert(input, "command");
    assert.equal(footer.map(g => g.unicode).join(""), "a".repeat(100) + "Z");
    assert.ok(footer.slice(0, 100).every(g => g.fontName === "LiberationSerif-Italic" && g.fontSize === 12));
    assert.equal(footer.at(-1)!.fontName, "LiberationSerif");
    const firstLine = footer.filter(g => g.baselineY === footer[0]!.baselineY);
    assert.equal(firstLine.length, 84); // 504pt / 6pt italic 'a'; upright would fit 94.
  });
}

for (const failure of ["input", "output", "cancel"] as const) it(`preserves italic footer source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Italic">Footer</text:p>', style("Italic", "paragraph", 'fo:font-style="italic"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel italic footer conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
