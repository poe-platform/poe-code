import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";

const source = "i ı I İ ";
const cases = [
  {properties: '<w:caps/><w:lang w:val="tr-TR"/>', expected: "İ I I İ "},
  {properties: '<w:caps/><w:lang w:val="en-US"/>', expected: "I I I İ "},
  {properties: '<w:caps/><w:lang w:val="az-Latn-AZ"/>', expected: "I I I İ "},
  {properties: '<w:caps w:val="off"/><w:lang w:val="tr-TR"/>', expected: source},
  {properties: '<w:rStyle w:val="Derived"/><w:caps/>', expected: "İ I I İ "},
  {properties: '<w:rStyle w:val="Derived"/><w:caps/><w:lang w:val="en-US"/>', expected: "I I I İ "},
  {properties: '<w:rStyle w:val="Derived"/><w:caps w:val="off"/>', expected: source},
  {properties: '<w:caps/>', expected: "İ I I İ "},
  {properties: '<w:caps/>', paragraph: '<w:pStyle w:val="Turkish"/>', expected: "İ I I İ "}
];
function document(table: boolean, literal: boolean) {
  const paragraphs = cases.map(test => `<w:p><w:pPr>${test.paragraph ?? ""}</w:pPr><w:r><w:t>before </w:t></w:r><w:r><w:rPr><w:sz w:val="24"/>${literal ? "" : test.properties}</w:rPr><w:t xml:space="preserve">${(literal ? test.expected : source).repeat(18)}</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>tail</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${table ? `<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>${paragraphs}</w:tc></w:tr></w:tbl>` : paragraphs}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="tr-TR"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:lang w:val="tr-TR"/></w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Turkish"><w:rPr><w:lang w:val="tr-TR"/></w:rPr></w:style></w:styles>')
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
for (const route of ["command", "buffered"]) for (const table of [false, true]) {
  it(`${route} preserves Turkish caps language, overrides and layout in ${table ? "tables" : "body"}`, async () => {
    const actual = await convert(document(table, false), route);
    const expected = await convert(document(table, true), route);
    assert.equal(actual.extractText(), expected.extractText());
    assert.equal(actual.pageCount, expected.pageCount);
    for (let page = 0; page < actual.pageCount; page++) assert.deepEqual(actual.getPage(page).evaluateDisplayList().glyphs, expected.getPage(page).evaluateDisplayList().glyphs);
  });
}
