import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const namespaces = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo" xmlns:table="table"';
const field = (format = "", cached = "99") => `<text:page-number text:select-page="current"${format ? ` style:num-format="${format}"` : ""}>${cached}</text:page-number>`;
const document = (body: string) => createStoredZipArchive({
  "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold" fo:color="#336699" fo:font-family="serif"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)
});

async function convert(input: Uint8Array, route: "command" | "file", range?: string) {
  const fs = createMemoryFuseFileSystem(), original = Uint8Array.from(input);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({PageRange: {type: "string", value: range}})}` : "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file"] as const) {
  it(`evaluates the supplied stale ODT body page number (${route})`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-body-page.odt", import.meta.url))), route);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.extractText().trim(), "Page: 1");
  });

  it(`evaluates uncached fields and preserves literal digits, page counts and span styling (${route})`, async () => {
    const pdf = await convert(document(`<text:p>99 Page: <text:span text:style-name="Bold">${field("", "")}</text:span> literal 99 count <text:page-count>777</text:page-count> default <text:page-number/></text:p>`), route);
    assert.equal(pdf.extractText().trim(), "99 Page: 1 literal 99 count 1 default 1");
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const number = glyphs.find(glyph => glyph.unicode === "1")!;
    assert.equal(number.fontName, "Times-Bold");
    assert.deepEqual([number.color.r, number.color.g, number.color.b], [0.2, 0.4, 0.6]);
    assert.equal(glyphs.filter(glyph => glyph.fontName === "Times-Bold").length, 1);
  });

  it(`formats each field on its physical page before page-range export (${route})`, async () => {
    const body = Array.from({length: 12}, (_, index) => `<text:p${index ? ' text:style-name="Break"' : ""}>Page: ${field()} Roman: ${field("i")} ${field("I")} Letters: ${field("a")} ${field("A")} Decimal: ${field("1")} total <text:page-count>99</text:page-count> literal 99</text:p>`).join("");
    const pdf = await convert(document(body), route, "10,2,1");
    assert.equal(pdf.pageCount, 3);
    for (const [index, [number, roman, letter]] of ([[10, "x", "j"], [2, "ii", "b"], [1, "i", "a"]] as const).entries()) {
      assert.equal(pdf.getPage(index).extractText().trim(), `Page: ${number} Roman: ${roman} ${roman.toUpperCase()} Letters: ${letter} ${letter.toUpperCase()} Decimal: ${number} total 12 literal 99`);
    }
  });

  it(`evaluates fields in a body table on its final page (${route})`, async () => {
    const pdf = await convert(document(`<text:p>First</text:p><text:p text:style-name="Break">Second</text:p><table:table><table:table-row><table:table-cell><text:p>  Table: ${field("I")} literal 99</text:p></table:table-cell></table:table-row></table:table>`), route);
    assert.equal(pdf.pageCount, 2);
    assert.ok(pdf.getPage(1).extractText().includes("Table: II literal 99"));
  });

  it(`evaluates page numbers after automatic pagination within one paragraph (${route})`, async () => {
    const pdf = await convert(document(`<text:p>${Array.from({length: 90}, () => `Page: ${field()} literal 99`).join("<text:line-break/>")}</text:p>`), route);
    assert.ok(pdf.pageCount >= 2);
    let count = 0;
    for (let index = 0; index < pdf.pageCount; index++) {
      const lines = pdf.getPage(index).extractText().trim().split("\n");
      for (const line of lines) assert.equal(line.trim(), `Page: ${index + 1} literal 99`);
      count += lines.length;
    }
    assert.equal(count, 90);
  });
}

for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and destination and cleans up ODT page fields on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel page-field conversion");
  const input = document(`<text:p>${Array.from({length: 90}, () => `Page: ${field()}`).join("<text:line-break/>")}</text:p>`), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally { await fs.destroy(); }
});
