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
  async function convert(input: Uint8Array) {
    const original = new Uint8Array(input), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    try {
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.equal(Buffer.compare(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx")!, original), 0);
      const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
      return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim());
    } finally { await fs.destroy(); }
  }

  for (const name of ["next", "continuous"]) it(`preserves supplied ${name} sections (${mode})`, async () => {
    const pages = await convert(readFileSync(new URL(`./fixtures/section-breaks/${name}.docx`, import.meta.url)));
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
    assert.deepEqual(await convert(document(body)), expected);
  });
}

for (const failure of ["input limit", "output limit", "cancellation", "mid-scan cancellation"] as const) it(`preserves files on section ${failure}`, async t => {
  const input = document(next), previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), controller = new AbortController();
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
