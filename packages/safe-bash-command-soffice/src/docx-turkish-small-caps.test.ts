import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";

const source = "i ı I İ ";
// Recorded LibreOffice WASM 24.8.8.0: Turkish dotted I, 80% lowercase glyphs;
// Azerbaijani keeps the English mapping in this build.
const cases = [
  {properties: '<w:smallCaps/><w:lang w:val="tr-TR"/>', expected: "İ I I İ ", small: true},
  {properties: '<w:smallCaps/><w:lang w:val="en-US"/>', expected: "I I I İ ", small: true},
  {properties: '<w:smallCaps/><w:lang w:val="az-Latn-AZ"/>', expected: "I I I İ ", small: true},
  {properties: '<w:smallCaps w:val="off"/><w:lang w:val="tr-TR"/>', expected: source, small: false},
  {properties: '<w:rStyle w:val="Derived"/>', expected: "İ I I İ ", small: true},
  {properties: '<w:rStyle w:val="Derived"/><w:lang w:val="en-US"/>', expected: "I I I İ ", small: true},
  {properties: '<w:rStyle w:val="Derived"/><w:smallCaps w:val="off"/>', expected: source, small: false},
  {properties: '<w:smallCaps/>', paragraph: '<w:pStyle w:val="Turkish"/>', expected: "İ I I İ ", small: true},
  {properties: '<w:smallCaps/><w:lang w:val="en-US"/>', paragraph: '<w:pStyle w:val="Turkish"/>', expected: "I I I İ ", small: true}
];
const run = (text: string, properties = "", size = 20) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:kern w:val="0"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(literal: boolean, defaultTurkish = false) {
  const tests = defaultTurkish ? [{properties: '<w:smallCaps/>', expected: "İ I I İ ", small: true, paragraph: ""}] : cases;
  const paragraphs = tests.map(test => {
    const content = literal ? [...test.expected.repeat(5)].map((char, i) => run(char, "", test.small && (i % source.length === 0 || i % source.length === 2) ? 16 : 20)).join("")
      : run(source.repeat(5), test.properties);
    return `<w:p><w:pPr>${test.paragraph ?? ""}</w:pPr>${run("before ", "", 12)}${content}${run("tail", "<w:b/>", 12)}</w:p><w:p>${run("next i ı I İ", "", 12)}</w:p>`;
  }).join("");
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="6000"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="${defaultTurkish ? "tr-TR" : "en-US"}"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:lang w:val="tr-TR"/><w:smallCaps/></w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Turkish"><w:rPr><w:lang w:val="tr-TR"/></w:rPr></w:style></w:styles>`)
  });
}
async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "buffered" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(route === "buffered" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
for (const route of ["command", "buffered"]) for (const defaults of [false, true]) {
  it(`${route} preserves Turkish small caps, sizes, language resets and wrapping (defaults=${defaults})`, async () => {
    const actual = await convert(document(false, defaults), route);
    const expected = await convert(document(true, defaults), route);
    assert.equal(actual.extractText(), expected.extractText());
    assert.equal(actual.pageCount, expected.pageCount);
    for (let page = 0; page < actual.pageCount; page++) {
      const painted = actual.getPage(page).evaluateDisplayList().glyphs;
      const literal = expected.getPage(page).evaluateDisplayList().glyphs;
      // Literal runs round their boundaries separately from automatic small-cap glyphs.
      for (const [index, glyph] of painted.entries()) assert.ok(Math.abs(glyph.matrix[4] - literal[index]!.matrix[4]) < 0.05);
      assert.deepEqual(painted.map(g => [g.unicode, g.fontName, g.fontSize, g.baselineY, g.color]), literal.map(g => [g.unicode, g.fontName, g.fontSize, g.baselineY, g.color]));
    }
    const glyphs = actual.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.slice(7, 14).map(g => [g.unicode, g.fontSize]), [["İ", 16], [" ", 20], ["I", 16], [" ", 20], ["I", 20], [" ", 20], ["İ", 20]]);
    assert.ok(glyphs.slice(7, 14).every(g => g.baselineY === glyphs[7]!.baselineY));
  });
}
