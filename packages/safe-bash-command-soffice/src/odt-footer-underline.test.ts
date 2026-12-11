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
    return {footer: glyphs.filter(g => g.baselineY < 100), paths: pdf.getPage(0).evaluateDisplayList().paths};
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file"] as const) {
  it(`retains the supplied single footer underline and plain glyph placement (${route})`, async () => {
    const load = async (name: string) => convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-underline/odt-footer-${name}.odt`, import.meta.url))), route);
    const plain = await load("arial12"), marked = await load("underline");
    assert.deepEqual(marked.footer, plain.footer);
    assert.equal(marked.footer.map(g => g.unicode).join(""), "FOOTER marker");
    assert.equal(plain.paths.length, 0);
    assert.equal(marked.paths.length, 1);
    const path = marked.paths[0]!, [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(end.x - start.x - 90.6) < 0.2);
    assert.ok(Math.abs(marked.footer[0]!.baselineY - start.y - 1.3) < 0.06);
    assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.001);
  });
  for (const reset of ['style:text-underline-style="none"', 'style:text-underline-type="none"']) {
    it(`inherits and resets footer underline across mixed spans: ${reset} (${route})`, async () => {
      const input = document('<text:p text:style-name="Child">A<text:span text:style-name="Off">B<text:span text:style-name="On">C</text:span>D</text:span>E</text:p><text:p>F<text:span text:style-name="On">G</text:span>H</text:p>',
        style("Parent", "paragraph", 'style:text-underline-style="solid" style:text-underline-type="single"') + style("Child", "paragraph", "", "Parent") + style("On", "text", 'style:text-underline-style="solid" style:text-underline-type="single"') + style("Off", "text", reset));
      const {footer, paths} = await convert(input, route);
      assert.equal(footer.map(g => g.unicode).join(""), "ABCDEFGH");
      for (const glyph of footer) {
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
        });
        assert.equal(strokes.length, Number("ACEG".includes(glyph.unicode)), glyph.unicode);
      }
    });
  }
}
