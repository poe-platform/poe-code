import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {DocxStoryContent} from "./docx-stories.js";
import {createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";

for (const instruction of ["DATE", ' DATE \\@ "yyyy-MM-dd" ', 'date \\@ "MMMM d, yyyy" \\* MERGEFORMAT']) {
  it(`keeps DATE result runs and surrounding story text: ${instruction}`, () => {
    const story = new DocxStoryContent(500, 700);
    story.add("Before ");
    story.marker("begin");
    story.instruction(instruction);
    story.marker("separate");
    story.add("2026-", {bold: true});
    story.add("12-16", {italic: true});
    story.marker("end", {size: 20});
    story.add(" After");
    story.finish();
    assert.deepEqual(story.parts, [
      {text: "Before "}, {text: "2026-", bold: true},
      {text: "12-16", italic: true}, {text: " After"}
    ]);
  });
}

it("bounds DATE results and rejects unterminated fields", () => {
  const story = new DocxStoryContent(20, 20);
  story.marker("begin");
  story.instruction("DATE");
  story.marker("separate");
  assert.throws(() => story.add("Long date result ".repeat(30)), /does not fit/);
  assert.throws(() => story.finish(), /Unterminated/);
});

for (const name of ["original", "control"]) it(`renders inherited DATE headers without changing the DOCX: ${name}`, () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-header-date/headers-${name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 9);
  const headers = ["FIRST SHARED HEADER LOCK 000073", "EVEN SHARED HEADER LOCK 000073", "SHARED DEFAULT Draft | 2026-12-16",
    "EVEN SHARED HEADER LOCK 000073", "SHARED DEFAULT Draft | 2026-12-16", "EVEN SHARED HEADER LOCK 000073",
    "FIRST SHARED HEADER LOCK 000073", "EVEN SHARED HEADER LOCK 000073", "FINAL DEFAULT Approved | 2026-12-16"];
  for (let page = 0; page < pdf.pageCount; page++) {
    const text = pdf.getPage(page).extractText();
    assert.ok(text.includes(`SECTION ${Math.floor(page / 3) + 1} PAGE ${page % 3 + 1} BODY LOCK 000073`), text);
    const header = pdf.getPage(page).evaluateDisplayList().glyphs.filter(glyph => glyph.baselineY > 720).map(glyph => glyph.unicode).join("");
    assert.equal(header, headers[page]);
  }
});

function document(complex: boolean, damage = "") {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const field = complex
    ? '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>DATE \\@ "yyyy-MM-dd"</w:instrText><w:fldChar w:fldCharType="separate"/><w:t>2026-12-16</w:t></w:r>' + (damage === "field" ? "" : '<w:r><w:fldChar w:fldCharType="end"/></w:r>')
    : '<w:fldSimple w:instr="DATE"><w:r><w:t>2026-12-16</w:t></w:r></w:fldSimple>';
  const parts: Record<string, string> = {
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="h"/><w:footerReference w:type="default" r:id="f"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="h" Type="${r}/header" Target="header.xml"/><Relationship Id="f" Type="${r}/footer" Target="footer.xml"/></Relationships>`
  };
  for (const [part, tag] of [["header", "hdr"], ["footer", "ftr"]]) parts[`word/${part}.xml`] = `<w:${tag} xmlns:w="${w}"><w:p><w:r><w:t xml:space="preserve">${part} Before </w:t></w:r>${field}<w:r><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:${tag}>`;
  if (damage === "missing-header") delete parts["word/header.xml"];
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  return damage === "zip" ? input.subarray(0, 100) : input;
}

for (const complex of [false, true]) it(`renders DATE in headers and footers through retained conversion: complex=${complex}`, async () => {
  const input = document(complex), original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    for (const kind of ["header", "footer"]) assert.ok(pdf.extractText().includes(`${kind} Before 2026-12-16 After`));
  } finally {await fs.destroy();}
});

for (const damage of ["zip", "missing-header", "field"]) it(`fails atomically for damaged DATE documents: ${damage}`, async () => {
  const input = document(true, damage), original = input.slice();
  const previous = new TextEncoder().encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  const sync = runSofficeCliSync(args, files);
  assert.equal(sync.exitCode, 1);
  assert.ok(sync.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(files.get("/input.pdf"), previous);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const result = await runSofficeFileCli(args, {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
