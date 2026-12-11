import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
const document = (body: string) => createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});

async function convert(source: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml"))))];
    const reopened = await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, ...io});
    assert.equal(reopened.exitCode, 0, diagnostic);
    return {nodes, pdf: PdfDocument.load(await readFuseFile(fs, "/input.pdf"))};
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file"] as const) {
  it(`retains the supplied total-page cache in an editable NUMPAGES field (${route})`, async () => {
    const {nodes, pdf} = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-body-pagecount.odt", import.meta.url))), route);
    const fields = nodes.filter(node => node.localName === "fldSimple");
    assert.equal(fields.length, 1);
    assert.equal(attribute(fields[0]!, "instr")?.trim(), "NUMPAGES");
    assert.equal(attribute(fields[0]!, "dirty"), "true");
    assert.deepEqual([...elements(fields[0]!)].filter(n => n.localName === "t").map(n => n.text), ["99"]);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.extractText().trim(), "Total: 1");
  });

  it(`recalculates total pages after a DOCX round trip instead of hardcoding one (${route})`, async () => {
    const source = document('<text:p>Total:<text:page-count>99</text:page-count> Literal:99</text:p><text:p text:style-name="Break">Total:<text:page-count/> Literal:99</text:p>');
    const {nodes, pdf} = await convert(source, route);
    const fields = nodes.filter(node => node.localName === "fldSimple");
    assert.equal(fields.length, 2);
    assert.ok(fields.every(field => attribute(field, "instr")?.trim() === "NUMPAGES" && attribute(field, "dirty") === "true"));
    assert.equal(pdf.pageCount, 2);
    for (const page of pdf.extractPages()) assert.equal(page.blocks.flatMap(block => block.lines.map(line => line.text)).join("\n"), "Total:2 Literal:99");
  });
}

it("retains total fields in headings, styled spans and table cells without absorbing neighboring text", async () => {
  const {nodes} = await convert(document('<text:h>Total:<text:page-count>98</text:page-count></text:h><text:p>Before <text:span text:style-name="Bold"><text:page-count>99</text:page-count></text:span> after 99</text:p><table:table><table:table-row><table:table-cell><text:p>Total:<text:page-count/> End:<text:page-count></text:page-count></text:p></table:table-cell></table:table-row></table:table>'), "command");
  const fields = nodes.filter(node => node.localName === "fldSimple");
  assert.equal(fields.length, 4);
  assert.ok(fields.every(field => attribute(field, "instr")?.trim() === "NUMPAGES"));
  assert.deepEqual(fields.map(field => [...elements(field)].filter(n => n.localName === "t").map(n => n.text).join("")), ["98", "99", "", ""]);
  assert.ok([...elements(fields[1]!)].some(node => node.localName === "b"));
  assert.ok(nodes.some(node => node.localName === "t" && node.text === " after 99"));
});

it("preserves total-page number format switches alongside PAGE fields", async () => {
  const source = document('<text:p><text:page-number>99</text:page-number>' + ["i", "I", "a", "A"].map(format => `<text:page-count style:num-format="${format}">99</text:page-count>`).join("") + '</text:p>');
  const {nodes} = await convert(source, "command");
  assert.deepEqual(nodes.filter(n => n.localName === "fldSimple").map(n => attribute(n, "instr")?.trim()), ["PAGE", ...["roman", "ROMAN", "alphabetic", "ALPHABETIC"].map(format => `NUMPAGES \\* ${format}`)]);
});
