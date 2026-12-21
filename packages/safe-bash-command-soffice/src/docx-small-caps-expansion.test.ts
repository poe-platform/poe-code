import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, writeFuseFile, readFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-small-caps-expansion.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(parts: Record<string, string>, sync: boolean) {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, encode(text)])));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(sync ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded actual LibreOffice WASM 24.8.8, Matbee 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0: both authored forms
// preserve FFI BEFORE open after, including the complete linked open.
for (const sync of [false, true]) for (const expected of reference)
it(`preserves recorded small-cap expansion and trailing text (${expected.id}, sync ${sync})`, async () => {
  const pdf = await convert(expected.parts, sync);
  assert.equal(pdf.pageCount, expected.pages);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "FFI BEFORE open after");
  // The reference trace expands ligature continuations and names the family;
  // this reader returns whole clusters and the face's PostScript name.
  const characters = display.glyphs.flatMap(g => [...g.unicode].map(character => [character, g.fontName, g.fontSize] as const));
  assert.deepEqual(characters.map(g => [g[0], g[1]]), expected.glyphs.map(g => [g[0], g[1] + "-Regular"]));
  characters.forEach((glyph, index) => assert.ok(Math.abs(glyph[2] - Number(expected.glyphs[index]![2])) < 0.00001));
  assert.ok(display.annotations.every(annotation => annotation.uri === expected.uri));
  const linked = display.glyphs.filter(glyph => {
    const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
    return display.annotations.some(annotation => x > annotation.rect[0] && x < annotation.rect[2] && y > annotation.rect[1] && y < annotation.rect[3]);
  });
  assert.equal(linked.map(g => g.unicode).join(""), "open");
});

it("preserves expanded text in a segmented synchronous PDF line", async () => {
  const body = "office ".repeat(9400) + "END";
  const properties = '<w:rFonts w:ascii="Calibri"/><w:sz w:val="2"/><w:w w:val="1"/><w:kern w:val="0"/>';
  const pdf = await convert({...reference[0]!.parts,
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr>${properties}<w:smallCaps/></w:rPr><w:t xml:space="preserve">ﬃ Before </w:t></w:r><w:r><w:rPr>${properties}</w:rPr><w:t>${body}</w:t></w:r></w:p></w:body></w:document>`
  }, true);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 1);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "FFI BEFORE " + body);
  assert.equal(glyphs.filter(glyph => glyph.unicode === "ffi").length, 9400);
});
