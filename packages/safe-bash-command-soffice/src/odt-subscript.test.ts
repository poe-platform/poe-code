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

{
  it(`preserves the recorded WASM subscript size and baseline (command)`, async () => {
    const {body, height} = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-subscript/input.odt", import.meta.url))), "command");
    assert.equal(body.map(g => g.unicode).join(""), "Before MARKER AfterAfter");
    for (const [index, glyph] of body.entries()) {
      const sub = index >= 7 && index < 13;
      assert.equal(glyph.fontSize, sub ? 7 : 12);
      if (index < 19) assert.ok(Math.abs(height - glyph.baselineY - (sub ? 66.25 : 65.25)) < 0.001);
    }
  });
  for (const [base, reduced, drop] of [[12, 7, 1], [20, 11.6, 1.7]]) {
    it(`inherits and resets subscript at ${base}pt (command)`, async () => {
      const input = document('<text:p text:style-name="Base">A<text:span text:style-name="Sub">B<text:span>C</text:span><text:span text:style-name="Off">D</text:span>E</text:span>F</text:p>',
        style("Base", "paragraph", `fo:font-size="${base}pt"`) + style("Parent", "text", 'style:text-position="sub 58%" style:text-underline-style="solid" style:text-line-through-style="solid"') + style("Sub", "text", "", "Parent") + style("Off", "text", 'style:text-position="0% 100%"'));
      const {body, paths} = await convert(input, "command");
      assert.equal(body.map(g => g.unicode).join(""), "ABCDEF");
      for (const [index, glyph] of body.entries()) {
        const sub = "BCE".includes(glyph.unicode);
        assert.equal(glyph.fontSize, sub ? reduced : base);
        assert.ok(Math.abs(body[0]!.baselineY - glyph.baselineY - (sub ? drop! : 0)) < 0.001);
        if (index) assert.ok(Math.abs(glyph.matrix[4] - body[index - 1]!.matrix[4] - body[index - 1]!.fontSize * ([0.667, 0.667, 0.722, 0.722, 0.667][index - 1]!)) < 0.01, "advance follows reduced size");
      }
      for (const glyph of body) {
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle;
        });
        assert.equal(strokes.length, "BCDE".includes(glyph.unicode) ? 2 : 0, "underline and strike survive position changes");
      }
    });
  }
}
