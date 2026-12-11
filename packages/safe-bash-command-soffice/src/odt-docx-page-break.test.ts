import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, breakBefore = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}>${breakBefore ? `<style:paragraph-properties fo:break-before="${breakBefore}"/>` : ""}</style:style>`;
function document(body: string, automatic: string, styles?: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    ...(styles === undefined ? {} : {"styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles></office:document-styles>`)})
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
async function convert(input: Uint8Array, route: "command" | "file", expected: boolean[], pages: string[][]) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const paragraphs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(p => p.children.find(n => n.localName === "pPr")?.children.some(n => n.localName === "pageBreakBefore") ?? false), expected);
    const pdf = await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, stdout, stderr});
    assert.equal(pdf.exitCode, 0, diagnostic);
    const rendered = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(rendered.pageCount, pages.length);
    assert.deepEqual(rendered.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), pages);
  } finally { await fs.destroy(); }
}
for (const route of ["command", "file"] as const) {
  it(`preserves supplied ODT page breaks in DOCX (${route})`, async () => {
    await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-page-break/input.odt", import.meta.url))), route, [false, true], [["First page"], ["Second page"]]);
  });
  it(`inherits page breaks and honors auto without blank initial pages (${route})`, async () => {
    await convert(document('<text:p text:style-name="Child">First</text:p><text:h text:style-name="Child">Second</text:h><text:p text:style-name="Reset">Same page</text:p><text:p>Unstyled</text:p>',
      style("Child", "", "Parent") + style("Reset", "auto", "Child"), style("Parent", "page")), route,
      [true, true, false, false], [["First"], ["Second", "Same page", "Unstyled"]]);
  });
  it(`preserves default page breaks and auto override (${route})`, async () => {
    await convert(document('<text:p>First</text:p><text:p>Second</text:p><text:p text:style-name="Reset">Same page</text:p>', style("Reset", "auto"),
      '<style:default-style style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:default-style>'), route,
      [true, true, false], [["First"], ["Second", "Same page"]]);
  });
  it(`keeps no-break paragraphs together without styles.xml (${route})`, async () => {
    await convert(document('<text:p>First</text:p><text:p text:style-name="Reset">Second</text:p>', style("Reset", "auto")), route,
      [false, false], [["First", "Second"]]);
  });
}
