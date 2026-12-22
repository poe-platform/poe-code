import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
const field = (format = "", cached = "99") => `<text:page-number text:select-page="current"${format ? ` style:num-format="${format}"` : ""}>${cached}</text:page-number>`;
const document = (body: string) => createStoredZipArchive({
  "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold" fo:color="#336699" fo:font-family="serif"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)
});

async function convert(input: Uint8Array, route: "command" | "file", format = "txt") {
  const fs = createMemoryFuseFileSystem(), original = Uint8Array.from(input);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", format, "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`]);
    return await readFuseFile(fs, `/input.${format}`);
  } finally { await fs.destroy(); }
}

{
  for (const [fixture, expected] of [["odt-body-page", ["Page: 1"]], ["odt-rtf-two-page", ["Page: 1", "Page: 2"]]] as const) {
    it(`expands current page fields from ${fixture} in TXT (command)`, async () => {
      const source = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odt`, import.meta.url)));
      const output = new TextDecoder().decode(await convert(source, "command"));
      assert.deepEqual(output.trim().split("\n").filter(Boolean), expected);
    });
  }
  it(`preserves surrounding paragraphs and literal numbers across a page break (command)`, async () => {
    const source = document(`<text:p>Before 99</text:p><text:p>Page: ${field()} literal 99</text:p><text:p text:style-name="Break">Between 99</text:p><text:p>Page: <text:span>${field("I", "")}</text:span> default <text:page-number/></text:p><text:p>After 99 count <text:page-count>777</text:page-count></text:p>`);
    const output = new TextDecoder().decode(await convert(source, "command"));
    assert.equal(output, "Before 99\nPage: 1 literal 99\nBetween 99\nPage: II default 2\nAfter 99 count 2\n");
  });
  it(`uses automatic pagination inside a paragraph for TXT fields (command)`, async () => {
    const source = document(`<text:p>${Array.from({length: 90}, () => `Page: ${field()} literal 99`).join("<text:line-break/>")}</text:p>`);
    const pdf = PdfDocument.load(await convert(source, "command", "pdf"));
    assert.ok(pdf.pageCount >= 2);
    const expected = Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).extractText().trim().split("\n").map(line => line.trim()).join("\n")).join("\n");
    const output = new TextDecoder().decode(await convert(source, "command"));
    assert.equal(output.trim(), expected);
  });
  it(`expands a field in a table on the second page (command)`, async () => {
    const source = document(`<text:p>First</text:p><text:p text:style-name="Break">Second</text:p><table:table><table:table-row><table:table-cell><text:p>Table: ${field()} literal 99</text:p></table:table-cell></table:table-row></table:table>`);
    assert.equal(new TextDecoder().decode(await convert(source, "command")), "First\nSecond\nTable: 2 literal 99\n\n");
  });
}

for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and destination and cleans up ODT TXT page fields on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel page-field conversion");
  const input = document(`<text:p>${Array.from({length: 90}, () => `Page: ${field()}`).join("<text:line-break/>")}</text:p>`), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    const operation = runSofficeFileCli(["--convert-to", "txt", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally { await fs.destroy(); }
});
