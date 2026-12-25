import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
function source(text: string, font = "Arial", properties = "", runProperties = "", preserve = true, width = 12240) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="24"/><w:kern w:val="0"/>${runProperties}</w:rPr><w:t${preserve ? ' xml:space="preserve"' : ""}>${text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, sync = false) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
  const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList().glyphs;
}

// Glyph advances recorded from LibreOffice WASM 2.7.2, at 12 pt.
for (const sync of [false, true]) for (const font of ["Arial", "Courier New"]) for (const spaces of [0, 1, 2, 4]) for (const highlight of [false, true]) {
  it(`retains ${spaces} authored leading spaces in ${font}${highlight ? " with highlight" : ""} (${sync ? "buffered" : "async"})`, async () => {
    const glyphs = await convert(source(" ".repeat(spaces) + "A", font, "", highlight ? '<w:highlight w:val="yellow"/>' : ""), sync);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), " ".repeat(spaces) + "A");
    assert.ok(Math.abs(glyphs.at(-1)!.matrix[4] - (90.1 + spaces * (font === "Arial" ? 3.324 : 7.2))) < 0.001);
    assert.ok(glyphs.every(glyph => glyph.fontSize === 12));
  });
}
for (const sync of [false, true]) {
  it(`honors xml:space and neighboring whitespace (${sync ? "buffered" : "async"})`, async () => {
    for (const [text, preserve, expected] of [["  A", true, "  A"], ["  A", false, "A"], ["A B", true, "A B"], ["A ", true, "A"], ["", true, ""], ["A", true, "A"]] as const) {
      const glyphs = await convert(source(text, "Arial", "", "", preserve), sync);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected);
    }
  });
  it(`includes leading spaces in fitting and preserves wrap separators (${sync ? "buffered" : "async"})`, async () => {
    const glyphs = await convert(source("  A B C", "Courier New", "", "", true, 4200), sync);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "  A B C");
    const a = glyphs.find(glyph => glyph.unicode === "A")!, b = glyphs.find(glyph => glyph.unicode === "B")!;
    assert.ok(b.baselineY < a.baselineY);
    assert.ok(Math.abs(a.matrix[4] - 104.5) < 0.001);
    assert.equal(b.matrix[4], 90.1);
  });
}
for (const sync of [false, true]) for (const alignment of ["left", "center", "right"]) it(`measures leading gaps with ${alignment} alignment and indentation (${sync ? "buffered" : "async"})`, async () => {
  const properties = `<w:jc w:val="${alignment}"/><w:ind w:left="240" w:firstLine="120"/>`;
  const plain = await convert(source("A", "Courier New", properties), sync);
  const spaced = await convert(source("  A", "Courier New", properties), sync);
  const shift = alignment === "left" ? 14.4 : alignment === "center" ? 7.2 : 0;
  assert.ok(Math.abs(spaced.at(-1)!.matrix[4] - plain[0]!.matrix[4] - shift) < 0.051);
});
it("keeps authored spaces before a tab without shifting its destination", async () => {
  const glyphs = await convert(source('  A</w:t><w:tab/><w:t>B', "Courier New", '<w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs>'));
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "  AB");
  assert.equal(glyphs.at(-1)!.matrix[4], 126.1);
});
for (const mode of ["file", "command"] as const) it(`retains leading spaces through ${mode} conversion and cleans storage`, async () => {
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>(), input = source("  A"), original = input.slice();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const signal = new AbortController().signal;
    const result = mode === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...io}) : await runSofficeFileCli(args, {filesystem: fs, signal, ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(await readFuseFile(backing, "/source.pdf")).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "  A");
    assert.ok(Math.abs(glyphs.at(-1)!.matrix[4] - 96.748) < 0.001);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), original);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
