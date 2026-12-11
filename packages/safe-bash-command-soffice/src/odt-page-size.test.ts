import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
async function convert(input: Uint8Array, route: "command" | "file", previous?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  if (previous) await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  return {result, diagnostic, output: await readFuseFile(fs, "/input.pdf")};
}

for (const route of ["command", "file"] as const) {
  it(`preserves the attached 5 by 7 inch ODT page (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-page-size.odt", import.meta.url)));
    const {result, diagnostic, output} = await convert(input, route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output), page = pdf.extractPages()[0]!;
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [360, 504]);
    assert.equal(pdf.extractText().trim(), "ODT marker");
  });
  for (const selection of ["default", "named", "inherited"]) for (const [width, height, expected] of [
    ["5in", "7in", [360, 504]], ["7in", "5in", [504, 360]], ["8.5in", "11in", [612, 792]]
  ] as const) it(`uses only the ${selection} layout ${width} by ${height} (${route})`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const selected = '<style:master-page style:name="Selected" style:page-layout-name="chosen"/>';
    const other = '<style:master-page style:name="Other" style:page-layout-name="wrong"/>';
    const input = createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" ${selection === "inherited" ? 'style:parent-style-name="Parent"' : 'style:master-page-name="Selected"'}/></office:automatic-styles><office:body><office:text><text:p${selection === "default" ? "" : ' text:style-name="Body"'}>Page marker</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:automatic-styles><style:page-layout style:name="wrong"><style:page-layout-properties fo:page-width="900pt" fo:page-height="1000pt"/></style:page-layout><style:page-layout style:name="chosen"><style:page-layout-properties fo:page-width="${width}" fo:page-height="${height}" style:print-orientation="${expected[0] > expected[1] ? "landscape" : "portrait"}"/></style:page-layout></office:automatic-styles><office:master-styles>${selection === "default" ? selected + other : other + selected}</office:master-styles></office:document-styles>`)
    });
    const {result, diagnostic, output} = await convert(input, route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output), page = pdf.extractPages()[0]!;
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], expected);
    assert.equal(pdf.extractText().trim(), "Page marker");
  });
}
