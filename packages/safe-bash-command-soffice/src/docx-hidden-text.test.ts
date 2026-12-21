import assert from "node:assert/strict";
import { it } from "node:test";
import { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (content: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr>${content}</w:p>`;
function document(body: string, styles = "", settings = "", parts: Record<string, Uint8Array> = {}) {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}" xmlns:x="urn:other"><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${styles}</w:styles>`),
    "word/settings.xml": encode(`<w:settings xmlns:w="${namespace}">${settings}</w:settings>`), ...parts
  });
}
async function convert(input: Uint8Array, alias: "soffice" | "libreoffice") {
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  let stderr = "";
  const result = await (alias === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({
    command: alias, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"]),
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  const output = await readFuseFile(fs, "/input.pdf");
  if (result.exitCode) assert.deepEqual(output, previous, "failed conversion preserves destination");
  return {output, stderr, exitCode: result.exitCode};
}
async function assertPdf(output: Uint8Array, control: Uint8Array, expected: string) {
  const pdf = PdfDocument.load(output), visible = PdfDocument.load(control);
  assert.equal(pdf.extractText().trim(), expected);
  assert.equal(pdf.pageCount, visible.pageCount);
  for (let index = 0; index < pdf.pageCount; index++) {
    assert.deepEqual(pdf.getPage(index).evaluateDisplayList().glyphs, visible.getPage(index).evaluateDisplayList().glyphs, "hidden content must not paint or occupy a line");
  }
  // Independently decode the PDF paint streams, so extraction alone cannot hide a leak.
  const streams = async (bytes: Uint8Array) => {
    const parsed = await PDFDocument.load(bytes);
    return parsed.getPages().map(page => {
      const contents = page.node.Contents();
      if (contents instanceof PDFRawStream) return [decodePDFRawStream(contents).decode()];
      if (!(contents instanceof PDFArray)) return [];
      return Array.from({length: contents.size()}, (_, index) => decodePDFRawStream(contents.lookup(index, PDFRawStream)).decode());
    });
  };
  assert.deepEqual(await streams(output), await streams(control));
}

for (const alias of ["soffice", "libreoffice"] as const) {
  it(`omits active hidden runs and hidden-only paragraphs with all on/off spellings (${alias})`, async () => {
    const on = ["", ' w:val="1"', ' w:val="true"', ' w:val="on"'];
    const off = ["0", "false", "off"];
    const first = paragraph(run("Public summary")), last = paragraph(run("After note"));
    const mixed = run("Before ", "<w:b/>") + run("after", "<w:i/>");
    const body = first + on.map(value => paragraph(run("Internal drafting note", `<w:vanish${value}/>`))).join("")
      + paragraph(run("Before ", "<w:b/>") + run("SECRET ", "<w:vanish/>") + run("after", "<w:i/>"))
      + off.map(value => paragraph(run(`Visible ${value}`, `<w:vanish w:val="${value}"/>`))).join("") + last;
    const control = first + paragraph(mixed) + off.map(value => paragraph(run(`Visible ${value}`))).join("") + last;
    const actual = await convert(document(body), alias), expected = await convert(document(control), alias);
    assert.equal(actual.exitCode, 0, actual.stderr); assert.equal(expected.exitCode, 0, expected.stderr);
    await assertPdf(actual.output, expected.output, "Public summary\nBefore after\nVisible 0\nVisible false\nVisible off\nAfter note");
  });

  if (alias === "soffice") it(`resolves defaults, paragraph/character basedOn styles, toggles and direct false (${alias})`, async () => {
    const styles = '<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:vanish/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>'
      + '<w:style w:type="character" w:styleId="Hidden"><w:name w:val="Hidden"/><w:rPr><w:vanish/></w:rPr></w:style>'
      + '<w:style w:type="character" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Hidden"/><w:rPr><w:vanish w:val="false"/></w:rPr></w:style>'
      + '<w:style w:type="character" w:styleId="Toggle"><w:name w:val="Toggle"/><w:basedOn w:val="Hidden"/><w:rPr><w:vanish/></w:rPr></w:style>';
    const body = paragraph(run("Hidden paragraph"), '<w:pStyle w:val="Child"/>')
      + paragraph(run("Visible override", '<w:vanish w:val="false"/><w:u w:val="none"/>'), '<w:pStyle w:val="Child"/>')
      + paragraph(run("Visible character reset", '<w:rStyle w:val="Derived"/>'))
      + paragraph(run("Hidden character child", '<w:rStyle w:val="Toggle"/>'));
    const actual = await convert(document(body, styles), alias);
    assert.equal(actual.exitCode, 0, actual.stderr);
    const control = await convert(document(paragraph(run("Visible override")) + paragraph(run("Visible character reset"))), alias);
    await assertPdf(actual.output, control.output, "Visible override\nVisible character reset");
    for (const [defaults, hidden] of [
      ['<w:docDefaults><w:rPrDefault><w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults>', false],
      ['<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:vanish/></w:rPr></w:style>', true]
    ] as const) {
      const actual = await convert(document(paragraph(run("Default text")) + paragraph(run("Visible override", '<w:vanish w:val="off"/><w:u w:val="none"/>')), defaults), alias);
      assert.equal(actual.exitCode, 0, actual.stderr);
      const control = await convert(document((hidden ? "" : paragraph(run("Default text", '<w:vanish w:val="off"/>'))) + paragraph(run("Visible override", '<w:vanish w:val="off"/><w:u w:val="none"/>')), defaults), alias);
      await assertPdf(actual.output, control.output, hidden ? "Visible override" : "Default text\nVisible override");
    }
  });

  if (alias === "soffice") it(`matches expanded names and keeps webHidden/specVanish distinct (${alias})`, async () => {
    const body = paragraph(run("Hidden prefix", `<alt:vanish xmlns:alt="${namespace}" alt:val="tr&#117;e"/>`))
      + paragraph(run("Visible foreign", '<x:vanish/>'))
      + paragraph(run("Visible web", '<w:webHidden/>'))
      + paragraph(run("Visible special", '<w:specVanish/>'))
      + paragraph('<w:del><w:r><w:delText>Deleted text</w:delText></w:r></w:del>' + run("Visible revision"))
      + paragraph(run("Visible history", '<w:rPrChange><w:rPr><w:vanish/></w:rPr></w:rPrChange>'));
    const actual = await convert(document(body), alias), labels = ["Visible foreign", "Visible web", "Visible special", "Visible revision", "Visible history"];
    assert.equal(actual.exitCode, 0, actual.stderr);
    const control = await convert(document(labels.map(label => paragraph(run(label))).join("")), alias);
    await assertPdf(actual.output, control.output, labels.join("\n"));
  });

  it(`rejects enabled printHiddenText deliberately and permits explicit false (${alias})`, async () => {
    const body = paragraph(run("Public summary")) + paragraph(run("Internal note", '<w:vanish/>'));
    for (const setting of alias === "soffice" ? ["", ' w:val="true"', ' w:val="on"', ' w:val="1"'] : [""]) {
      const result = await convert(document(body, "", `<w:printHiddenText${setting}/>`), alias);
      assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("printHiddenText"), result.stderr);
    }
    const control = await convert(document(paragraph(run("Public summary"))), alias);
    for (const value of alias === "soffice" ? ["false", "off", "0"] : ["false"]) {
      const actual = await convert(document(body, "", `<w:printHiddenText w:val="${value}"/>`), alias);
      assert.equal(actual.exitCode, 0, actual.stderr);
      await assertPdf(actual.output, control.output, "Public summary");
    }
  });
}

it("omits hidden breaks, empty-run paragraphs, table text and header text (soffice)", async () => {
  const alias = "soffice";
  const first = paragraph(run("First")), last = paragraph(run("Last"));
  const hidden = '<w:r><w:rPr><w:vanish/></w:rPr><w:br w:type="page"/><w:tab/><w:t>SECRET</w:t></w:r>';
  const section = '<w:sectPr><w:headerReference w:type="default" w:id="header"/></w:sectPr>';
  const table = (content: string) => `<w:tbl><w:tr><w:tc>${paragraph(content)}</w:tc></w:tr></w:tbl>`;
  const parts = (body: string) => ({
    "word/header.xml": new TextEncoder().encode(`<w:hdr xmlns:w="${namespace}">${body}</w:hdr>`),
    "word/_rels/document.xml.rels": new TextEncoder().encode('<Relationships><Relationship Id="header" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header.xml"/></Relationships>')
  });
  const actual = await convert(document(first + paragraph(hidden + run("")) + paragraph("") + table(run("Cell ") + hidden + run("visible")) + last + section, "", "", parts(paragraph(run("Hidden header", "<w:vanish/>")) + paragraph(run("Header")))), alias);
  const control = await convert(document(first + paragraph("") + table(run("Cell ") + run("visible")) + last + section, "", "", parts(paragraph(run("Header")))), alias);
  assert.equal(actual.exitCode, 0, actual.stderr); assert.equal(control.exitCode, 0, control.stderr);
  await assertPdf(actual.output, control.output, PdfDocument.load(control.output).extractText().trim());
});
