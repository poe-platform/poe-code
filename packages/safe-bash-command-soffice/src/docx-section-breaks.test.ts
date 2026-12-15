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
        return {text: page.extractText().trim(), width: page.width, height: page.height, glyphs: page.evaluateDisplayList().glyphs};
      });
    } finally { await fs.destroy(); }
  }

  it(`applies the supplied next-page section margins (${mode})`, async () => {
    const pages = await convert(readFileSync(new URL("./fixtures/section-breaks/section-margins.docx", import.meta.url)));
    assert.deepEqual(pages.map(page => page.text), ["First section", "Second section"]);
    // Supplied LibreOffice WASM PDF: first glyphs at x90.1 and x144.1 points.
    for (const [index, left] of [90, 144].entries()) assert.ok(Math.abs(pages[index]!.glyphs[0]!.matrix[4] - left) < 0.2);
  });

  for (const mixed of [false, true]) it(`keeps each section's margins through wrapping and overflow (${mode}, mixed=${mixed})`, async () => {
    const first = section("nextPage", margins);
    const second = section("nextPage", '<w:pgMar w:left="2880" w:right="2160" w:top="2160" w:bottom="2880"/>')
      .replace('w:w="12240" w:h="15840"', mixed ? 'w:w="15840" w:h="12240"' : 'w:w="12240" w:h="15840"');
    const text = "WWWW wide words ".repeat(24).trim();
    const body = paragraph(text).repeat(6);
    const firstControl = await convert(document(paragraph("First") + first));
    const secondControl = await convert(document(body + second));
    const pages = await convert(document(paragraph("First", first) + body + second));
    assert.ok(secondControl.length > 1);
    assert.deepEqual(pages, [...firstControl, ...secondControl], "later margins must not change preceding pages; overflow uses the incoming section");
    for (const page of pages.slice(1)) {
      assert.equal(page.glyphs[0]!.matrix[4], 144.1);
      assert.ok(page.text.includes("\n"));
      for (const glyph of page.glyphs) assert.ok(glyph.bbox[0] >= 144 && glyph.bbox[2] <= page.width - 108 && glyph.bbox[1] >= 144 && glyph.bbox[3] <= page.height - 108);
    }
  });

  it(`preserves matching margins and resets omitted margins (${mode})`, async () => {
    const custom = section("nextPage", margins);
    const customPage = (await convert(document(paragraph("Text") + custom)))[0]!;
    const defaultPage = (await convert(document(paragraph("Text") + section("nextPage", "<w:pgMar/>"))))[0]!;
    const pages = await convert(document(paragraph("Text", custom) + paragraph("Text", custom) + paragraph("Text") + section()));
    assert.deepEqual(pages, [customPage, customPage, defaultPage]);
  });

  it(`uses each section's header and footer distances (${mode})`, async () => {
    const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const reference = '<w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/>';
    const first = section("nextPage", margins).replace("<w:sectPr>", `<w:sectPr>${reference}`);
    const second = section("nextPage", '<w:pgMar w:left="2880" w:top="2160" w:header="1200" w:footer="960"/>');
    const input = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${paragraph("First", first)}${paragraph("Second")}${second}</w:body></w:document>`),
      "word/_rels/document.xml.rels": new TextEncoder().encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="header" Type="${r}/header" Target="header.xml"/><Relationship Id="footer" Type="${r}/footer" Target="footer.xml"/></Relationships>`),
      "word/header.xml": new TextEncoder().encode(`<w:hdr xmlns:w="${w}">${paragraph("HEADER")}</w:hdr>`),
      "word/footer.xml": new TextEncoder().encode(`<w:ftr xmlns:w="${w}">${paragraph("FOOTER")}</w:ftr>`)
    });
    const pages = await convert(input);
    assert.equal(pages.length, 2);
    for (const [index, left] of [90, 144].entries()) {
      const glyphs = pages[index]!.glyphs;
      const header = glyphs.find(glyph => glyph.unicode === "H")!;
      const footer = glyphs.find(glyph => glyph.unicode === "F" && glyph.baselineY < 100)!;
      assert.equal(header.matrix[4], left + 0.1);
      assert.equal(footer.matrix[4], left + 0.1);
      const firstHeader = pages[0]!.glyphs.find(glyph => glyph.unicode === "H")!;
      const firstFooter = pages[0]!.glyphs.find(glyph => glyph.unicode === "F" && glyph.baselineY < 100)!;
      assert.equal(header.baselineY, firstHeader.baselineY - (index ? 24 : 0));
      assert.equal(footer.baselineY, firstFooter.baselineY + (index ? 12 : 0));
    }
  });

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
    ["fractional dimensions and explicit orientation", paragraph("First", portrait) + paragraph("Second") + section().replace('w:w="12240" w:h="15840"', 'w:w="11906" w:h="16838" w:orient="landscape"'), [["First", 612, 792], ["Second", 21001 * 72 / 2540, 29700 * 72 / 2540]]],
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
  const input = document(next.replace("<w:sectPr>", `<w:sectPr>${margins}`).replaceAll('w:w="12240" w:h="15840"', 'w:w="15840" w:h="12240"').replace('w:w="15840" w:h="12240"', 'w:w="12240" w:h="15840"')), previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), controller = new AbortController();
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

for (const mode of ["command", "sync"] as const) it(`rejects invalid later section margins atomically (${mode})`, async () => {
  const input = document(paragraph("First", section("nextPage", margins)) + paragraph("Second") + section("nextPage", '<w:pgMar w:left="bad"/>'));
  const previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  let stderr = "";
  try {
    const args = ["--convert-to", "pdf", "/input.docx"];
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 1);
    assert.ok(("stderr" in result ? result.stderr : stderr).includes("margin"));
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf"), previous);
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), input);
  } finally { await fs.destroy(); }
});
