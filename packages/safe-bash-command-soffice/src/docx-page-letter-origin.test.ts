import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (instruction = "PAGE", complex = false) => complex
  ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("999")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
  : `<w:fldSimple w:instr="${instruction}">${run("999")}</w:fldSimple>`;
function fixture(format: string, start: number, explicit: string) {
  const values = field() + run("/") + field("PAGE", true) + run("/") + field(`PAGE \\* ${explicit}`) + run("/") + field(`PAGE \\* ${explicit}`, true);
  const paragraph = (label: string) => `<w:p>${run(label + ": ")}${values}</w:p>`;
  const table = (label: string) => `<w:tbl><w:tblPr><w:tblW w:w="7000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="7000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="7000" w:type="dxa"/></w:tcPr>${paragraph(label)}</w:tc></w:tr></w:tbl>`;
  const body = Array.from({length: 3}, (_, i) => (i ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : '') + paragraph("Body") + table("Table")).join("");
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/><w:pgNumType w:fmt="${format}" w:start="${start}"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="header" Type="${r}/header" Target="header.xml"/><Relationship Id="footer" Type="${r}/footer" Target="footer.xml"/></Relationships>`,
    "word/header.xml": `<w:hdr xmlns:w="${w}">${paragraph("Header")}</w:hdr>`,
    "word/footer.xml": `<w:ftr xmlns:w="${w}">${table("Footer")}</w:ftr>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
async function convert(input: Uint8Array, route: "command" | "sync" | "async", failure = false) {
  const original = input.slice(), previous = new TextEncoder().encode("previous output");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, failure ? 1 : 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!;
    if (failure) {assert.deepEqual(output, previous); return;}
    return PdfDocument.load(output);
  } finally {await fs.destroy();}
}

// Direct Matbee LibreOffice WASM 2.7.2 (LibreOfficeDev 24.8.8.0.0), wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: recorded inherited and explicit
// PAGE text. No ODT export/reopen is involved in these expectations.
const cases = [
  ["upperLetter", 27, "ALPHABETIC", ["AA", "BB", "CC"], ["AA", "AB", "AC"]],
  ["upperLetter", 51, "ALPHABETIC", ["YY", "ZZ", "AAA"], ["AY", "AZ", "BA"]],
  ["lowerLetter", 27, "alphabetic", ["aa", "bb", "cc"], ["aa", "ab", "ac"]],
  ["lowerLetter", 51, "alphabetic", ["yy", "zz", "aaa"], ["ay", "az", "ba"]],
  ["upperLetter", 1, "ALPHABETIC", ["A", "B", "C"], ["A", "B", "C"]],
  ["upperLetter", 25, "ALPHABETIC", ["Y", "Z", "AA"], ["Y", "Z", "AA"]],
  ["upperRoman", 51, "ROMAN", ["LI", "LII", "LIII"], ["LI", "LII", "LIII"]],
  ["lowerRoman", 51, "roman", ["li", "lii", "liii"], ["li", "lii", "liii"]],
  ["decimal", 51, "Arabic", ["51", "52", "53"], ["51", "52", "53"]]
] as const;
for (const route of ["command", "sync"] as const)
for (const [format, start, explicit, inherited, switched] of cases)
it(`keeps inherited ${format} PAGE distinct from ${explicit} at ${start} (${route})`, async () => {
  const pdf = (await convert(fixture(format, start, explicit), route))!;
  assert.equal(pdf.pageCount, 3);
  for (let page = 0; page < 3; page++) {
    const text = pdf.getPage(page).extractText();
    for (const label of ["Body", "Table", "Header", "Footer"])
      assert.ok(text.includes(`${label}: ${inherited[page]}/${inherited[page]}/${switched[page]}/${switched[page]}`), text);
  }
});
it("uses inherited letters through the asynchronous SDK", async () => {
  const pdf = (await convert(fixture("upperLetter", 51, "ALPHABETIC"), "async"))!;
  assert.ok(pdf.getPage(2).extractText().includes("Body: AAA/AAA/BA/BA"));
});
for (const route of ["command", "sync", "async"] as const)
it(`rejects oversized inherited letters without replacing output (${route})`, async () => {
  await convert(fixture("upperLetter", 26 * 16384 + 1, "ALPHABETIC"), route, true);
});

it("retains inherited and explicit PAGE values for text export", async () => {
  const input = fixture("upperLetter", 51, "ALPHABETIC"), original = input.slice();
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "txt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  const text = new TextDecoder().decode(files.get("/input.txt"));
  for (const value of ["YY/YY/AY/AY", "ZZ/ZZ/AZ/AZ", "AAA/AAA/BA/BA"])
    assert.ok(text.includes(`Body: ${value}`), text);
});
