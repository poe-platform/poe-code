import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (footer: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:font-face-decls><style:font-face style:name="Serif" svg:font-family="Arial"/></office:font-face-decls><office:automatic-styles>${style("Body", "paragraph", 'fo:font-family="Courier New" fo:font-size="14pt" fo:font-weight="bold"')}</office:automatic-styles><office:body><office:text><text:p text:style-name="Body">BODY marker</text:p></office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:font-face-decls><style:font-face style:name="Serif" svg:font-family="'Times New Roman'"/></office:font-face-decls><office:styles>${styles}</office:styles><office:automatic-styles>${automatic}</office:automatic-styles><office:master-styles><style:master-page style:name="Standard"><style:footer>${footer}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    return {footer: glyphs.filter(g => g.baselineY < 100), body: glyphs.filter(g => g.baselineY >= 100)};
  } finally { await fs.destroy(); }
}

{
  for (const [name, color] of [["red", [255, 0, 0]], ["arial12", [0, 0, 0]]] as const) {
    it(`preserves the supplied ${name} footer paint (command)`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-color/odt-footer-${name}.odt`, import.meta.url)));
      const {footer, body} = await convert(input, "command");
      assert.equal(footer.map(g => g.unicode).join(""), "FOOTER marker");
      assert.deepEqual(footer.map(g => [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))), footer.map(() => color));
      assert.ok(body.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
    });
  }

  it(`inherits paragraph and default colors and restores nested footer paint (command)`, async () => {
    const input = document('<text:p text:style-name="Child">Red<text:span text:style-name="BlueChild">Blue<text:span text:style-name="Black">Black</text:span><text:span><![CDATA[Nested]]></text:span><text:s/>Space<text:tab/>Tab</text:span>Red</text:p><text:p>Default</text:p><text:p text:style-name="Missing">Missing</text:p>',
      '<style:default-style style:family="paragraph"><style:text-properties fo:color="#00ff00"/></style:default-style>' +
      style("Parent", "paragraph", 'fo:color="#ff0000"') + style("Parent", "text", 'fo:color="#ffffff"') + style("Blue", "text", 'fo:color="#0000ff"'),
      style("Child", "paragraph", "", "Parent") + style("BlueChild", "text", "", "Blue") + style("Black", "text", 'fo:color="#000000"'));
    const {footer} = await convert(input, "command");
    // Tabs have no painted glyph; text:s still contributes its literal space.
    const expected = [["Red", [255, 0, 0]], ["Blue", [0, 0, 255]], ["Black", [0, 0, 0]], ["Nested SpaceTab", [0, 0, 255]], ["Red", [255, 0, 0]], ["DefaultMissing", [0, 255, 0]]] as const;
    assert.deepEqual(footer.map(g => [g.unicode, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))]), expected.flatMap(([text, color]) => Array.from(text, c => [c, color])));
  });
}
