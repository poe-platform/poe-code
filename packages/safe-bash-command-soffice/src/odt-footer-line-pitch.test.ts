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

for (const route of ["command", "file"] as const) {
  for (const [size, pitch] of [[12, 13.8], [24, 27.6]] as const) it(`uses the supplied ${size}pt footer line pitch (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-arial${size}-two.odt`, import.meta.url)));
    const {footer} = await convert(input, route);
    assert.equal(footer.map(g => g.unicode).join(""), "FOOTER markerSECOND marker");
    const baselines = [...new Set(footer.map(g => g.baselineY))];
    assert.equal(baselines.length, 2);
    assert.ok(Math.abs(baselines[0]! - baselines[1]! - pitch) < 0.002, `expected ${pitch}pt, got ${baselines[0]! - baselines[1]!}`);
    assert.ok(footer.every(g => g.bbox[0] >= 0 && g.bbox[1] >= 0 && g.bbox[2] <= 612 && g.bbox[3] <= 792));
  });

  it(`uses the largest run on each small mixed-size footer line (${route})`, async () => {
    const input = document('<text:p text:style-name="Small">A<text:span text:style-name="Larger">B</text:span>C</text:p><text:p text:style-name="Small">D<text:span text:style-name="Larger">E</text:span>F</text:p><text:p text:style-name="Small">G</text:p>',
      style("Small", "paragraph", 'fo:font-family="Arial" fo:font-size="6pt"') + style("Larger", "text", 'fo:font-size="8pt"'));
    const {footer} = await convert(input, route);
    assert.equal(footer.map(g => g.unicode).join(""), "ABCDEFG");
    assert.deepEqual(footer.map(g => g.fontSize), [6, 8, 6, 6, 8, 6, 6]);
    const baselines = [...new Set(footer.map(g => g.baselineY))];
    assert.equal(baselines.length, 3);
    assert.ok(Math.abs(baselines[0]! - baselines[1]! - 9.2) < 0.002);
    assert.ok(Math.abs(baselines[1]! - baselines[2]! - 6.9) < 0.002);
    assert.ok(footer.every(g => g.bbox[1] >= 0 && g.bbox[3] <= 792));
  });
}
