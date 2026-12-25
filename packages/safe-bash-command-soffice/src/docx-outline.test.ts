import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

async function outlines(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes), result: {title: string; depth: number; page: number}[] = [];
  const walk = (parent: PDFDict, depth: number) => {
    let previous: PDFRef | undefined;
    for (let ref = parent.get(PDFName.of("First")); ref instanceof PDFRef;) {
      const item = pdf.context.lookup(ref, PDFDict);
      assert.equal(pdf.context.lookup(item.get(PDFName.of("Parent"))), parent);
      assert.equal(item.get(PDFName.of("Prev")), previous);
      const destination = item.lookup(PDFName.of("Dest"), PDFArray);
      const page = pdf.getPages().findIndex(page => page.ref === destination.get(0));
      assert.ok(page >= 0);
      result.push({title: item.lookup(PDFName.of("Title"), PDFString, PDFHexString).decodeText(), depth, page});
      if (item.has(PDFName.of("First"))) walk(item, depth + 1);
      previous = ref;
      ref = item.get(PDFName.of("Next"));
    }
    assert.equal(parent.get(PDFName.of("Last")), previous);
    assert.ok(Math.abs(parent.lookup(PDFName.of("Count"), PDFNumber).asNumber()) > 0);
  };
  const root = pdf.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  if (root) walk(root, 0);
  return result;
}

for (const route of ["sync", "async", "command"] as const)
for (const name of ["headings", "pages", "plain", ...(route === "sync" ? ["native", "native-plain"] : [])]) it(`preserves native DOCX heading navigation (${route}, ${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/heading-outline/${name}.docx`, import.meta.url))), original = input.slice();
  const files = new Map<string, Uint8Array>([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const output = route === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!;
  const expected = name.endsWith("plain") ? [] : [
    {title: name === "native" ? "Overview" : "Overview café", depth: 0, page: 0},
    {title: name === "native" ? "Details" : "Détails — résumé", depth: 1, page: name === "pages" ? 1 : 0},
    {title: "Conclusion", depth: 0, page: name === "pages" ? 2 : 0}
  ];
  assert.deepEqual(await outlines(output), expected);
  // Native LibreOffice 26.8.2.2 exports the small fixtures; 24.2.7.2 exports native/native-plain.
  // pdf-lib independently checks hierarchy, titles, sibling links and destination pages.
  assert.deepEqual(await outlines(readFileSync(new URL(`./fixtures/heading-outline/${name}.pdf`, import.meta.url))), expected);
  const pdf = PdfDocument.load(output);
  for (const entry of expected) assert.ok(pdf.getPage(entry.page).extractText().includes(entry.title));
  if (!name.startsWith("native")) for (const text of ["Overview café", "Détails — résumé", "Conclusion", "Body 1", "Body 2", "Body 3"]) assert.ok(pdf.extractText().includes(text));
  assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), original);
  await fs.destroy();
});

const paragraph = (title: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${title}</w:t></w:r></w:p>`;
const document = (body: string, styles = "") => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
});
for (const convert of [runSofficeCliSync, runSofficeCli]) {
  it(`resolves outline inheritance and excludes visually styled body paragraphs (${convert.name})`, async () => {
    const styles = '<w:style w:type="paragraph" w:styleId="Parent"><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Custom"><w:name w:val="Heading 3"/></w:style>';
    const source = document(paragraph("Root", '<w:pStyle w:val="Heading1"/>')
      + paragraph("Inherited", '<w:pStyle w:val="Child"/>')
      + paragraph("Named", '<w:pStyle w:val="Custom"/>')
      + paragraph("Body override", '<w:pStyle w:val="Heading1"/><w:outlineLvl w:val="9"/>')
      + paragraph("Document title", '<w:pStyle w:val="Title"/>')
      + paragraph("Direct", '<w:outlineLvl w:val="0"/>'), styles);
    const files = new Map([["/input.docx", source]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await outlines(files.get("/input.pdf")!), [
      {title: "Root", depth: 0, page: 0}, {title: "Inherited", depth: 1, page: 0},
      {title: "Named", depth: 2, page: 0}, {title: "Direct", depth: 0, page: 0}
    ]);
  });
  it(`records a wrapped heading once on its actual overflow page (${convert.name})`, async () => {
    const title = "Wrapped heading ".repeat(8).trim();
    const source = document(paragraph("Filler").repeat(52) + paragraph(title, '<w:pStyle w:val="Heading1"/><w:keepLines/>'));
    const files = new Map([["/input.docx", source]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await outlines(files.get("/input.pdf")!), [{title, depth: 0, page: 1}]);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.ok(pdf.getPage(1).extractText().includes("Wrapped heading"));
  });
}
for (const failure of ["output limit", "cancellation"] as const) it(`preserves input and previous output on outline ${failure}`, async () => {
  const input = document(paragraph("Heading", '<w:pStyle w:val="Heading1"/>')), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  await fs.destroy();
});

for (const convert of [runSofficeCliSync, runSofficeCli]) {
  it(`preserves non-Latin and supplementary Unicode outline titles (${convert.name})`, async () => {
    // Keep the title-encoding check on the supported unshaped CJK path.
    const styles = '<w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults>';
    const title = "Résumé 日本語 𠮷", files = new Map([["/input.docx", document(paragraph(title, '<w:pStyle w:val="Heading1"/>'), styles)]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await outlines(files.get("/input.pdf")!), [{title, depth: 0, page: 0}]);
    if (convert === runSofficeCliSync) {
      const glyph = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "𠮷");
      assert.ok(glyph?.outline?.segments.length, "supplementary title character has an embedded outline");
    }
  });
  it(`retargets outlines to selected pages and omits excluded headings (${convert.name})`, async () => {
    const files = new Map<string, Uint8Array>([["/input.docx", readFileSync(new URL("./fixtures/heading-outline/pages.docx", import.meta.url))]]);
    assert.equal((await convert(["--convert-to", 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"2-3"}}', "/input.docx"], files)).exitCode, 0);
    assert.deepEqual(await outlines(files.get("/input.pdf")!), [{title: "Détails — résumé", depth: 0, page: 0}, {title: "Conclusion", depth: 0, page: 1}]);
  });
}
