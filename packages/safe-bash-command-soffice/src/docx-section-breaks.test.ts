import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import { OfficeXml, type OfficeElement } from "./retained-office-xml.js";

const section = (type = "nextPage", margins = "") => `<w:sectPr>${type ? `<w:type w:val="${type}"/>` : ""}<w:pgSz w:w="12240" w:h="15840"/>${margins}</w:sectPr>`;
const paragraph = (label: string, properties = "", end = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${label}</w:t>${end}</w:r></w:p>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
const next = paragraph("First", section()) + paragraph("Second") + section();
const margins = '<w:pgMar w:left="1800" w:top="1200" w:right="1440" w:bottom="1440"/>';

for (const mode of ["command", "async", "sync"] as const) {
  async function convert(input: Uint8Array, filter = "pdf") {
    const original = new Uint8Array(input), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", filter, "/input.docx"];
    let stderr = "";
    try {
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.equal(Buffer.compare(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx")!, original), 0);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
      const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
      return Array.from({length: pdf.pageCount}, (_, index) => {
        const page = pdf.getPage(index);
        return {text: page.extractText().trim(), width: page.width, height: page.height};
      });
    } finally { await fs.destroy(); }
  }

  const portrait = section();
  const landscape = section().replace('w:w="12240" w:h="15840"', 'w:w="15840" w:h="12240" w:orient="landscape"');
  for (const [label, body, expected] of [
    ["portrait then landscape", paragraph("Portrait", portrait) + paragraph("Landscape") + landscape, [["Portrait", 612, 792], ["Landscape", 792, 612]]],
    ["portrait landscape portrait", paragraph("First", portrait) + paragraph("Middle", landscape) + paragraph("Last") + portrait, [["First", 612, 792], ["Middle", 792, 612], ["Last", 612, 792]]],
    ["homogeneous landscape continuous", paragraph("First", landscape) + paragraph("Second") + landscape.replace("nextPage", "continuous"), [["First\nSecond", 792, 612]]],
    ["continuous size change", paragraph("Portrait", portrait) + paragraph("Landscape") + landscape.replace("nextPage", "continuous"), [["Portrait", 612, 792], ["Landscape", 792, 612]]],
    ["explicit break overlap and within section", paragraph("First", portrait, '<w:br w:type="page"/>') + paragraph("Second", "", '<w:br w:type="page"/><w:t>Third</w:t>') + landscape, [["First", 612, 792], ["Second", 792, 612], ["Third", 792, 612]]],
    ["table in landscape section", paragraph("First", portrait) + `<w:tbl><w:tr><w:tc>${paragraph("Table")}</w:tc></w:tr></w:tbl>` + landscape, [["First", 612, 792], ["Table", 792, 612]]],
    ["keep-next in mixed sections", paragraph("First", "<w:keepNext/>" + portrait) + paragraph("Second", "<w:keepLines/>") + landscape, [["First", 612, 792], ["Second", 792, 612]]],
    ["fractional dimensions and explicit orientation", paragraph("First", portrait) + paragraph("Second") + section().replace('w:w="12240" w:h="15840"', 'w:w="11906" w:h="16838" w:orient="landscape"'), [["First", 612, 792], ["Second", 595.3, 841.9]]],
    ["missing size uses Letter", paragraph("Landscape", landscape) + paragraph("Default") + "<w:sectPr/>", [["Landscape", 792, 612], ["Default", 612, 792]]]
  ] as const) it(`retains section dimensions: ${label} (${mode})`, async () => {
    const pages = await convert(document(body));
    assert.deepEqual(pages.map(page => [page.text, page.width, page.height]), expected);
  });

  it(`ends keep-next chains at a continuous size change (${mode})`, async () => {
    const filler = `<w:p><w:r>${'<w:t>Fill</w:t><w:br/>'.repeat(38)}</w:r></w:p>`;
    const first = paragraph("First", "<w:keepNext/>" + portrait);
    const second = paragraph("Second", "<w:keepLines/>", '<w:br/><w:t>More</w:t>'.repeat(10));
    const pages = await convert(document(filler + first + second + landscape.replace("nextPage", "continuous")));
    assert.equal(pages.length, 2);
    assert.ok(pages[0]!.text.endsWith("First"));
    assert.ok(pages[1]!.text.startsWith("Second"));
  });

  it(`wraps text using each section's width (${mode})`, async () => {
    const text = "word ".repeat(20).trim();
    const pages = await convert(document(paragraph(text, portrait) + paragraph(text) + landscape));
    assert.equal(pages[0]!.text.split("\n").length, 2);
    assert.equal(pages[1]!.text, text);
  });

  it(`keeps section dimensions through overflow pagination (${mode})`, async () => {
    const lines = Array.from({length: 90}, (_, index) => `<w:t>Line ${index}</w:t><w:br/>`).join("");
    const pages = await convert(document(paragraph("Portrait", portrait) + `<w:p><w:r>${lines}</w:r></w:p>` + landscape));
    assert.ok(pages.length >= 4);
    assert.deepEqual([pages[0]!.width, pages[0]!.height], [612, 792]);
    for (const page of pages.slice(1)) assert.deepEqual([page.width, page.height], [792, 612]);
    assert.equal(pages.slice(1).map(page => page.text).join("\n"), Array.from({length: 90}, (_, index) => `Line ${index}`).join("\n"));
  });

  it(`keeps selected PDF page dimensions (${mode})`, async () => {
    const pages = await convert(document(paragraph("First", portrait) + paragraph("Middle", landscape) + paragraph("Last") + portrait), 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"2-3"}}');
    assert.deepEqual(pages.map(page => [page.text, page.width, page.height]), [["Middle", 792, 612], ["Last", 612, 792]]);
  });

  for (const [name, expected] of [
    ["mixed-last", [["Section 1", 612, 792], ["Section 2", 792, 612]]],
    ["mixed", [["Section 1", 612, 792], ["Section 2", 792, 612], ["Section 3", 612, 792]]],
    ["landscape-control", [["Section 1\nSection 2", 792, 612]]]
  ] as const) it(`matches supplied native section dimensions: ${name} (${mode})`, async () => {
    const pages = await convert(readFileSync(new URL(`./fixtures/section-breaks/${name}.docx`, import.meta.url)));
    // Exact dimensions and text order from the supplied LibreOffice 24.2 PDFs.
    assert.deepEqual(pages.map(page => [page.text, page.width, page.height]), expected);
  });

  for (const name of ["next", "continuous"]) it(`preserves supplied ${name} sections (${mode})`, async () => {
    const pages = (await convert(readFileSync(new URL(`./fixtures/section-breaks/${name}.docx`, import.meta.url)))).map(page => page.text);
    // Page membership matches the supplied LibreOffice 24.2 PDFs.
    assert.equal(pages.length, name === "next" ? 2 : 1);
    assert.ok(pages[0]!.includes("Section 1"));
    assert.ok(pages.at(-1)!.includes("Section 2"));
    if (name === "next") {
      assert.ok(!pages[0]!.includes("Section 2"));
      assert.ok(!pages[1]!.includes("Section 1"));
    }
  });

  for (const [label, body, expected] of [
    ["next-page boundary", next, ["First", "Second"]],
    ["default next-page type", paragraph("First", section("continuous")) + paragraph("Second") + section(""), ["First", "Second"]],
    ["incoming continuous type", paragraph("First", section()) + paragraph("Second") + section("continuous"), ["First\nSecond"]],
    ["mixed transitions", paragraph("First", section()) + paragraph("Second", section("continuous")) + paragraph("Third") + section(), ["First\nSecond", "Third"]],
    ["page-break-before overlap", paragraph("First", section()) + paragraph("Second", "<w:pageBreakBefore/>") + section(), ["First", "Second"]],
    ["explicit-break overlap", paragraph("First", section(), '<w:br w:type="page"/>') + paragraph("Second") + section(), ["First", "Second"]],
    ["explicit break within section", paragraph("First", section()) + paragraph("Second", "", '<w:br w:type="page"/><w:t>Third</w:t>') + section(), ["First", "Second", "Third"]],
    ["table at section start", paragraph("First", section()) + `<w:tbl><w:tr><w:tc>${paragraph("Second")}</w:tc></w:tr></w:tbl>` + section(), ["First", "Second"]],
    ["multiple paragraphs per section", paragraph("First") + paragraph("Last", section()) + paragraph("Second") + section(), ["First\nLast", "Second"]],
    ["empty middle section", paragraph("First", section()) + paragraph("", section()) + paragraph("Third") + section(), ["First", "", "Third"]],
    ["matching custom margins", paragraph("First", section("nextPage", margins)) + paragraph("Second") + section("nextPage", margins), ["First", "Second"]],
    ["single section", paragraph("First") + section(), ["First"]],
    ["keep-next across boundary", paragraph("First", "<w:keepNext/>" + section()) + paragraph("Second") + section(), ["First", "Second"]]
  ] as const) it(`handles ${label} (${mode})`, async () => {
    assert.deepEqual((await convert(document(body))).map(page => page.text), expected);
  });
}

for (const failure of ["input limit", "output limit", "cancellation", "mid-scan cancellation"] as const) it(`preserves files on section ${failure}`, async t => {
  const input = document(next.replaceAll('w:w="12240" w:h="15840"', 'w:w="15840" w:h="12240"').replace('w:w="15840" w:h="12240"', 'w:w="12240" w:h="15840"')), previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  if (failure === "cancellation") controller.abort();
  let cancelledInSection = false;
  if (failure === "mid-scan cancellation") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function(this: OfficeXml, element: OfficeElement, name: string, insensitive = false) {
      const result = await attribute.call(this, element, name, insensitive);
      if (name === "val" && await this.name(element.name) === "type") { cancelledInSection = true; controller.abort(); }
      return result;
    });
  }
  try {
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), failure.endsWith("cancellation") ? {name: "AbortError"} : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    if (failure === "mid-scan cancellation") assert.ok(cancelledInSection);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const mode of ["command", "sync"] as const) it(`rejects differing section margins atomically (${mode})`, async () => {
  const input = document(paragraph("First", section("nextPage", margins)) + paragraph("Second") + section("nextPage", "<w:pgMar/>"));
  const previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  let stderr = "";
  try {
    const args = ["--convert-to", "pdf", "/input.docx"];
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 1);
    assert.ok(("stderr" in result ? result.stderr : stderr).includes("differing page margins"));
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf"), previous);
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), input);
  } finally { await fs.destroy(); }
});
