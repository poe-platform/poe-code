import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { toByteSource } from "safe-bash-contracts/io";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeCli } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const section = (start?: number, reference = false) => `<w:sectPr>${reference ? '<w:footerReference w:type="default" r:id="footer"/>' : ""}${start === undefined ? "" : `<w:pgNumType w:start="${start}"/>`}</w:sectPr>`;
function document(starts: (number | undefined)[], overflow = false) {
  let body = "";
  for (const [index, start] of starts.entries()) {
    body += paragraph(`Section ${index + 1} first`);
    if (overflow) body += Array.from({length: 75}, (_, line) => paragraph(`Line ${index + 1}.${line}`)).join("");
    body += paragraph(`Section ${index + 1} second`, "<w:pageBreakBefore/>");
    body += index === starts.length - 1 ? section(start, index === 0) : paragraph("", section(start, index === 0));
  }
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body}</w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="footer" Type="${r}/footer" Target="footer.xml"/></Relationships>`,
    "word/footer.xml": `<w:ftr xmlns:w="${w}"><w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr="PAGE"><w:r><w:t>999</w:t></w:r></w:fldSimple><w:r><w:t xml:space="preserve"> of </w:t></w:r><w:fldSimple w:instr="NUMPAGES"><w:r><w:t>999</w:t></w:r></w:fldSimple></w:p></w:ftr>`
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

  it(`honors the supplied DOCX page start (${mode})`, async () => {
    const pdf = await convert(readFileSync(new URL("./fixtures/page-number-start/input.docx", import.meta.url)));
    assert.equal(pdf.pageCount, 1);
    // Supplied LibreOffice WASM 2.7.2 reference displays Page 5.
    assert.ok(pdf.extractText().includes("Page 5"), pdf.extractText());
  });
  for (const [starts, expected] of [
    [[5], [5, 6]], [[undefined], [1, 2]], [[0], [0, 1]],
    [[5, 2, undefined], [5, 6, 2, 3, 4, 5]],
    [[undefined, 5], [1, 2, 5, 6]], [[5, undefined], [5, 6, 7, 8]]
  ] as const) it(`numbers sections ${JSON.stringify(starts)} (${mode})`, async () => {
    const pdf = await convert(document([...starts]));
    assert.equal(pdf.pageCount, expected.length);
    for (const [index, number] of expected.entries()) assert.ok(pdf.getPage(index).extractText().includes(`Page ${number} of ${expected.length + (starts[1] === 2 ? 1 : 0)}`), pdf.getPage(index).extractText());
  });
  it(`selects physical pages across a numbering restart (${mode})`, async () => {
    const pdf = await convert(document([5, 2, undefined]), "2-5");
    assert.equal(pdf.pageCount, 4);
    for (const [index, number] of [6, 2, 3, 4].entries()) assert.ok(pdf.getPage(index).extractText().includes(`Page ${number} of 7`));
    assert.ok(pdf.getPage(0).extractText().includes("Section 1 second"));
    assert.ok(pdf.getPage(3).extractText().includes("Section 3 first"));
  });
  it(`continues logical numbering through automatic pagination (${mode})`, async () => {
    const pdf = await convert(document([5], true));
    assert.ok(pdf.pageCount > 2);
    for (let index = 0; index < pdf.pageCount; index++) assert.ok(pdf.getPage(index).extractText().includes(`Page ${index + 5} of ${pdf.pageCount}`));
  });
  it(`retains repeated footer references at a section restart (${mode})`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(document([5, 2])));
    const xml = new TextDecoder().decode(entries["word/document.xml"]);
    entries["word/document.xml"] = new TextEncoder().encode(xml.replace(section(2), section(2, true)));
    const pdf = await convert(createStoredZipArchive(entries));
    assert.equal(pdf.pageCount, 4);
    for (const [index, number] of [5, 6, 2, 3].entries()) assert.ok(pdf.getPage(index).extractText().includes(`Page ${number} of 5`));
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`preserves files on page-number ${failure}`, async () => {
  const input = document([5, 2]), previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  try {
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
