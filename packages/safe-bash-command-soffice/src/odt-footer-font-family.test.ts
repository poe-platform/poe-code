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
  for (const [name, font, width] of [["size-only", "LiberationSerif", 125.37], ["default-arial", "LiberationSans", 135.9], ["default-times", "LiberationSerif", 125.37]] as const) {
    it(`resolves the supplied ${name} footer at 18pt (command)`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-font-family/odt-footer-${name}.odt`, import.meta.url)));
      const {footer, body} = await convert(input, "command");
      assert.equal(footer.map(g => g.unicode).join(""), "FOOTER marker");
      assert.ok(footer.every(g => g.fontName === font && g.fontSize === 18));
      assert.ok(footer.every(g => g.bbox[0] >= 54 && g.bbox[2] <= 558));
      // Advances from the attached LibreOffice WASM PDFs; baseline parity is separate.
      const last = footer.at(-1)!;
      assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - footer[0]!.matrix[4] - width) < 0.15);
      assert.equal(body.map(g => g.unicode).join(""), "BODY marker");
      assert.ok(body.every(g => g.fontName === "LiberationSans" && g.fontSize === 11));
    });
  }

  for (const paragraph of ['<text:p>', '<text:p text:style-name="Child">']) {
    it(`uses the Writer serif default for ${paragraph} without an authored family (command)`, async () => {
      const input = document(`${paragraph}FOOTER marker</text:p>`,
        '<style:default-style style:family="paragraph"><style:text-properties fo:font-size="18pt"/></style:default-style>' +
        style("Parent", "paragraph", 'fo:font-size="18pt"') + style("Child", "paragraph", "", "Parent"));
      const {footer} = await convert(input, "command");
      assert.equal(footer.map(g => g.unicode).join(""), "FOOTER marker");
      assert.ok(footer.every(g => g.fontName === "LiberationSerif" && g.fontSize === 18));
    });
  }

  for (const [name, font, width] of [["arial", "LiberationSans", 83.05], ["times", "LiberationSerif", 76.615]] as const) {
    it(`preserves the supplied ${name} footer family and 11pt size (command)`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-font-family/odt-footer-${name}11.odt`, import.meta.url)));
      const {footer, body} = await convert(input, "command");
      assert.equal(footer.map(g => g.unicode).join(""), "FOOTER marker");
      assert.ok(footer.every(g => g.fontName === font && g.fontSize === 11));
      assert.equal(body.map(g => g.unicode).join(""), "BODY marker");
      assert.ok(body.every(g => g.fontName === "LiberationSans" && g.fontSize === 11));
      // Independent advances from the supplied LibreOffice WASM controls.
      const last = footer.at(-1)!;
      assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - footer[0]!.matrix[4] - width) < 0.1);
    });
  }

  it(`inherits named footer styles and restores nested serif, mono and sans spans (command)`, async () => {
    const input = document('<text:p text:style-name="Child">Ré&amp;<text:span text:style-name="MonoChild">Mono<text:span text:style-name="Sans">Sans</text:span><text:span><![CDATA[Nested]]></text:span><text:s/>Space<text:tab/>Tab</text:span>Serif</text:p><text:p>Default</text:p>',
      style("Parent", "paragraph", 'style:font-name="Serif" fo:font-size="11pt"') + style("Parent", "text", 'fo:font-family="Arial"') + style("Mono", "text", 'fo:font-family="Courier New"'),
      style("Child", "paragraph", "", "Parent") + style("MonoChild", "text", "", "Mono") + style("Sans", "text", 'fo:font-family="Arial"'));
    const {footer, body} = await convert(input, "command");
    // Inspect painted glyphs: tabs do not contribute a synthetic space.
    const expected = [["Ré&", "LiberationSerif"], ["Mono", "LiberationMono"], ["Sans", "LiberationSans"], ["Nested SpaceTab", "LiberationMono"], ["Serif", "LiberationSerif"], ["Default", "LiberationSerif"]];
    assert.deepEqual(footer.map(g => [g.unicode, g.fontName]), expected.flatMap(([text, font]) => Array.from(text!, c => [c, font])));
    assert.deepEqual(footer.map(g => g.fontSize), expected.flatMap(([text]) => Array.from(text!, () => text === "Default" ? 12 : 11)));
    assert.equal(body.map(g => g.unicode).join(""), "BODY marker");
    assert.ok(body.every(g => g.fontName === "LiberationMono-Bold" && g.fontSize === 14));
    for (let index = 1; index < footer.length; index++) {
      const previous = footer[index - 1]!, current = footer[index]!;
      if (current.baselineY === previous.baselineY) assert.ok(current.bbox[0] >= previous.bbox[2] - 0.01, "adjacent families do not overlap");
    }
  });

  it(`wraps footer text using its inherited monospace family (command)`, async () => {
    const input = document(`<text:p>${"i".repeat(100)}</text:p>`, '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="monospace" fo:font-size="11pt"/></style:default-style>');
    const {footer} = await convert(input, "command");
    assert.equal(footer.map(g => g.unicode).join(""), "i".repeat(100));
    assert.ok(footer.every(g => g.fontName === "LiberationMono" && g.fontSize === 11 && g.bbox[2] <= 558.01));
    const baselines = [...new Set(footer.map(g => g.baselineY))];
    assert.deepEqual(baselines.map(y => footer.filter(g => g.baselineY === y).length), [76, 24]);
  });

  it(`preserves mixed footer sizes while changing font families (command)`, async () => {
    const input = document('<text:p text:style-name="Serif">Serif<text:span text:style-name="Mono">Mono<text:span text:style-name="Sans">Sans</text:span>Mono</text:span>Serif</text:p>',
      style("Serif", "paragraph", 'fo:font-family="Times New Roman" fo:font-size="17pt"') +
      style("Mono", "text", 'fo:font-family="Courier New" fo:font-size="9pt"') +
      style("Sans", "text", 'fo:font-family="Arial" fo:font-size="13pt"'));
    const {footer} = await convert(input, "command");
    const expected = [["Serif", "LiberationSerif", 17], ["Mono", "LiberationMono", 9], ["Sans", "LiberationSans", 13], ["Mono", "LiberationMono", 9], ["Serif", "LiberationSerif", 17]] as const;
    assert.deepEqual(footer.map(g => [g.unicode, g.fontName, g.fontSize]), expected.flatMap(([text, font, size]) => Array.from(text, c => [c, font, size])));
  });
}
