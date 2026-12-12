import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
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

const changes = '<text:tracked-changes><text:changed-region text:id="i"><text:insertion/></text:changed-region><text:changed-region text:id="f"><text:format-change/></text:changed-region></text:tracked-changes>';
const start = '<text:change-start text:change-id="i"/>';
const end = '<text:change-end text:change-id="i"/>';

for (const route of ["command", "file"] as const) {
  it(`underlines only the supplied tracked insertion (${route})`, async () => {
    const load = async (name: string) => convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-review-${name}.odt`, import.meta.url))), route);
    const plain = await load("plain"), marked = await load("insertion");
    assert.equal(plain.paths.length, 0);
    assert.equal(marked.body.map(g => g.unicode).join(""), "Before INSERTED MARKER after.Second body paragraph.");
    assert.ok(marked.paths.length > 0);
    const starts = marked.paths.flatMap(path => path.segments.filter(s => s.kind === "move").map(s => s.x));
    const ends = marked.paths.flatMap(path => path.segments.filter(s => s.kind === "line").map(s => s.x));
    assert.ok(Math.abs(Math.min(...starts) - marked.body[7]!.matrix[4]) < 0.001);
    assert.ok(Math.abs(Math.max(...ends) - marked.body[22]!.matrix[4] - marked.body[22]!.advanceWidth) < 0.001);
    for (const path of marked.paths) {
      const [a, b] = path.segments;
      assert.ok(a?.kind === "move" && b?.kind === "line");
      assert.ok(a.x >= 92.6 && b.x <= 211.6);
      assert.ok(Math.abs(marked.height - a.y - 66.55) < 0.001);
    }
  });
  it(`keeps insertion underlines across wrapping, spans and paragraphs (${route})`, async () => {
    const input = document(changes + '<text:p>A' + start + '<text:span>' + 'I '.repeat(100) + '</text:span></text:p><text:p>III' + end + 'B<text:change-start text:change-id="f"/>C<text:change-end text:change-id="f"/>D</text:p>', "");
    const {body, paths} = await convert(input, route);
    assert.equal(body.map(g => g.unicode).join("").split(" ").join(""), 'A' + 'I'.repeat(103) + 'BCD');
    assert.ok(new Set(body.map(g => g.baselineY)).size >= 3);
    for (const glyph of body.filter(g => g.unicode !== " ")) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = paths.filter(path => {
        const [a, b] = path.segments;
        return a?.kind === "move" && b?.kind === "line" && a.x < middle && b.x > middle && a.y < glyph.baselineY && a.y > glyph.baselineY - 3;
      });
      assert.equal(strokes.length, Number(glyph.unicode === "I"), glyph.unicode);
    }
  });
}
