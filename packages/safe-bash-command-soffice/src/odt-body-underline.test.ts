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
const document = (body: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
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
    return {height: pdf.getPage(0).height, body: glyphs, paths: pdf.getPage(0).evaluateDisplayList().paths};
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file"] as const) {
  it(`retains the supplied single body underline and plain glyph placement (${route})`, async () => {
    const load = async (name: string) => convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-body-underline/odt-body-${name}.odt`, import.meta.url))), route);
    const plain = await load("plain"), marked = await load("underline");
    assert.deepEqual(marked.body, plain.body);
    assert.equal(marked.body.map(g => g.unicode).join(""), "ODT marker");
    assert.equal(plain.paths.length, 0);
    assert.ok(marked.paths.length > 0);
    let right = 54;
    for (const path of marked.paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(start.x - right) < 0.001, "continuous underline including the space");
      right = end.x;
      // Reference WASM: top-down Y66.55, baseline65.25, X54.1–120.1.
      assert.ok(Math.abs(marked.height - start.y - 66.55) < 0.001);
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.001);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    }
    assert.ok(Math.abs(right - 120.1) < 0.11);
    assert.ok(Math.abs(right - 54 - 66) < 0.001);
    assert.ok(Math.abs(marked.height - marked.body[0]!.baselineY - 65.25) < 0.001);
    assert.equal(marked.body[0]!.fontSize, 12);
  });
  for (const reset of ['style:text-underline-style="none"', 'style:text-underline-type="none"']) {
    it(`inherits and resets body underline across mixed spans: ${reset} (${route})`, async () => {
      const input = document('<text:p text:style-name="Child">A<text:span text:style-name="Off">B<text:span text:style-name="On">C</text:span>D</text:span>E</text:p><text:p>F<text:span text:style-name="On">G</text:span>H</text:p>',
        style("Parent", "paragraph", 'style:text-underline-style="solid" style:text-underline-type="single"') + style("Child", "paragraph", "", "Parent") + style("On", "text", 'style:text-underline-style="solid" style:text-underline-type="single"') + style("Off", "text", reset));
      const {body, paths} = await convert(input, route);
      assert.equal(body.map(g => g.unicode).join(""), "ABCDEFGH");
      for (const glyph of body) {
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
