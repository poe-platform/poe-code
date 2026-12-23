import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { toByteSource } from "safe-bash-contracts/io";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (name = "PAGE") => `<w:fldSimple w:instr="${name}">${run("999")}</w:fldSimple>`;
function document(sections: {format?: string; start?: number}[], overflow = false) {
  let body = "";
  for (const [index, {format, start}] of sections.entries()) {
    body += `<w:p>${run(`Section ${index + 1} body `)}${field()}</w:p>`;
    if (overflow) body += Array.from({length: 75}, (_, line) => paragraph(`Line ${line}`)).join("");
    body += paragraph(`Section ${index + 1} second`, "<w:pageBreakBefore/>");
    body += `<w:tbl><w:tr><w:tc><w:p>${run("Table ")}${field()}</w:p></w:tc></w:tr></w:tbl>`;
    const section = `<w:sectPr>${index ? "" : '<w:footerReference w:type="default" r:id="footer"/>'}<w:pgNumType${format ? ` w:fmt="${format}"` : ""}${start === undefined ? "" : ` w:start="${start}"`}/></w:sectPr>`;
    body += index === sections.length - 1 ? section : paragraph("", section);
  }
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body}</w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="footer" Type="${r}/footer" Target="footer.xml"/></Relationships>`,
    "word/footer.xml": `<w:ftr xmlns:w="${w}"><w:p>${run("Page ")}${field()}${run(" of ")}${field("NUMPAGES")}</w:p></w:ftr>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}

for (const mode of ["sync", "async", "command"] as const) {
  async function convert(input: Uint8Array, range?: string) {
    const original = Uint8Array.from(input), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({PageRange: {type: "string", value: range}})}` : "pdf", "/input.docx"];
    let diagnostic = "";
    try {
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
      assert.equal(Buffer.compare(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx")!, original), 0);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
      return PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    } finally { await fs.destroy(); }
  }

  it(`formats the supplied DOCX lowerRoman footer (${mode})`, async () => {
    const pdf = await convert(readFileSync(new URL("./fixtures/page-number-format/input.docx", import.meta.url)));
    assert.equal(pdf.pageCount, 1);
    assert.ok(pdf.extractText().trim().split("\n").includes("i"), pdf.extractText());
  });
  for (const [format, start, expected, total] of [
    ["lowerRoman", undefined, ["i", "ii"], "ii"], ["upperRoman", 4, ["IV", "V"], "II"],
    ["lowerLetter", 26, ["z", "aa"], "b"], ["upperLetter", 26, ["Z", "AA"], "B"],
    [undefined, undefined, ["1", "2"], "2"], ["decimal", 5, ["5", "6"], "2"]
  ] as const) it(`formats PAGE in stories, body and tables: ${format}, ${start} (${mode})`, async () => {
    const pdf = await convert(document([{...(format && {format}), ...(start !== undefined && {start})}]));
    assert.equal(pdf.pageCount, 2);
    for (const [index, number] of expected.entries()) assert.ok(pdf.getPage(index).extractText().includes(`Page ${number} of ${total}`), pdf.getPage(index).extractText());
    assert.ok(pdf.getPage(0).extractText().includes(`Section 1 body ${expected[0]}`), pdf.extractText());
    assert.ok(pdf.getPage(1).extractText().includes(`Table ${expected[1]}`), pdf.extractText());
  });
  it(`changes section numerals while retaining physical PageRange and the global total (${mode})`, async () => {
    const pdf = await convert(document([{format: "lowerRoman"}, {format: "upperLetter", start: 26}, {}]), "2-5");
    assert.equal(pdf.pageCount, 4);
    // Restarting at even page 26 inserts an omitted blank page into NUMPAGES.
    for (const [index, [number, total]] of [["ii", "vii"], ["Z", "G"], ["AA", "G"], ["28", "7"]].entries()) assert.ok(pdf.getPage(index).extractText().includes(`Page ${number} of ${total}`), pdf.getPage(index).extractText());
    assert.ok(pdf.getPage(0).extractText().includes("Section 1 second"));
    assert.ok(pdf.getPage(3).extractText().includes("Section 3 body 28"));
  });
  it(`keeps section formatting through automatic pagination (${mode})`, async () => {
    const pdf = await convert(document([{format: "lowerRoman"}], true));
    assert.ok(pdf.pageCount > 2 && pdf.pageCount <= 10);
    const expected = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];
    for (let index = 0; index < pdf.pageCount; index++) assert.ok(pdf.getPage(index).extractText().includes(`Page ${expected[index]} of ${expected[pdf.pageCount - 1]}`), pdf.getPage(index).extractText());
  });
}
