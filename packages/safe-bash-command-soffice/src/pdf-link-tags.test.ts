import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, PDFString, PDFHexString} from "pdf-lib";
import {PdfDocument, dictGet, parseContentOperators} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("./fixtures/pdf-link-tags/visible-hyperlinks.docx", import.meta.url)));
// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0: Standard maps to P.
// Input SHA256 96a6c15742677accd4c4da94e0ea53a52db252f72f92d0dfd2dc1aa1e37d2e17.
// Reference PDF SHA256 e30638c06e7224ad4650d3f84a55492600c8d7f562285e6b2a2ba685d94411e0.
const reference = [
  {role: "P", text: "Before "},
  {role: "Link", text: "Red", uri: "https://example.org/FF0000"},
  {role: "Link", text: "Blue", uri: "https://example.org/0000FF"},
  {role: "P", text: " After"}
];

async function inspect(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes), parsed = PdfDocument.load(bytes);
  const root = pdf.catalog.lookup(PDFName.of("StructTreeRoot"), PDFDict);
  const documentRef = root.lookup(PDFName.of("K"), PDFArray).get(0);
  const document = pdf.context.lookup(documentRef, PDFDict);
  assert.equal(document.lookup(PDFName.of("S"), PDFName).decodeText(), "Document");
  const parents = root.lookup(PDFName.of("ParentTree"), PDFDict).lookup(PDFName.of("Nums"), PDFArray);
  const parentMap = new Map<number, ReturnType<PDFArray["get"]>>();
  for (let i = 0; i < parents.size(); i += 2) parentMap.set(parents.lookup(i, PDFNumber).asNumber(), parents.get(i + 1));
  const result: typeof reference[] = [];
  for (let page = 0; page < pdf.getPageCount(); page++) {
    const pageRef = pdf.getPage(page).ref, content = parsed.getPage(page), original = content.getRawContentStream();
    const entries = pdf.context.lookup(parentMap.get(pdf.getPage(page).node.lookup(PDFName.of("StructParents"), PDFNumber).asNumber()), PDFArray);
    const marked = new Set<number>();
    let active: number | undefined;
    for (const command of parseContentOperators(original)) {
      if (command.operator === "BDC") {
        const properties = command.operands[1], mcid = properties?.kind === "dict" ? dictGet(properties, "MCID") : undefined;
        if (mcid?.kind === "number") {
          assert.equal(active, undefined, "MCID sequences must not nest");
          active = mcid.value; assert.equal(marked.has(active), false); marked.add(active);
        }
      } else if (command.operator === "EMC") active = undefined;
    }
    const glyphs = content.evaluateDisplayList().glyphs;
    const seen = new Set<number>(), annotationRefs = new Set<string>(), rows: typeof reference = [];
    function walk(ref: PDFRef, parent: PDFRef) {
      const element = pdf.context.lookup(ref, PDFDict);
      assert.equal(element.get(PDFName.of("P")), parent);
      assert.equal(element.get(PDFName.of("Pg")), pageRef);
      const role = element.lookup(PDFName.of("S"), PDFName).decodeText();
      assert.ok(role === "P" || role === "Link");
      const k = element.lookup(PDFName.of("K"));
      const kids = k instanceof PDFArray ? k.asArray() : [k];
      let uri: string | undefined;
      for (const kid of kids) if (kid instanceof PDFDict) {
        assert.equal(role, "Link");
        assert.equal(kid.lookup(PDFName.of("Type"), PDFName).decodeText(), "OBJR");
        const annotationRef = kid.get(PDFName.of("Obj"));
        assert.ok(annotationRef instanceof PDFRef);
        assert.ok(pdf.getPage(page).node.lookup(PDFName.of("Annots"), PDFArray).asArray().includes(annotationRef));
        const annotation = pdf.context.lookup(annotationRef, PDFDict);
        assert.equal(parentMap.get(annotation.lookup(PDFName.of("StructParent"), PDFNumber).asNumber()), ref);
        const target = annotation.lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("URI"));
        assert.ok(target instanceof PDFString || target instanceof PDFHexString); uri = target.decodeText();
        annotationRefs.add(annotationRef.toString());
      }
      if (role === "Link") assert.ok(uri, "Link owns its clickable annotation");
      for (const kid of kids) {
        if (kid instanceof PDFRef) { assert.equal(role, "P"); walk(kid, ref); }
        else if (kid instanceof PDFNumber) {
          const mcid = kid.asNumber(); assert.equal(seen.has(mcid), false); seen.add(mcid);
          assert.equal(entries.get(mcid), ref);
          assert.ok(marked.has(mcid));
          const text = glyphs.filter(glyph => glyph.mcid === mcid).map(glyph => glyph.unicode).join("");
          if (text) rows.push({role, text, ...(uri ? {uri} : {})});
        }
      }
    }
    for (const kid of document.lookup(PDFName.of("K"), PDFArray).asArray()) {
      assert.ok(kid instanceof PDFRef);
      if (pdf.context.lookup(kid, PDFDict).get(PDFName.of("Pg")) === pageRef) walk(kid, documentRef as PDFRef);
    }
    content.setRawContentStream(original);
    assert.equal(seen.size, marked.size);
    assert.equal(annotationRefs.size, content.evaluateDisplayList().annotations.length);
    result.push(rows);
  }
  return result;
}

async function convert(input: Uint8Array, tagged: boolean, route: "sync" | "command", range?: string) {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({UseTaggedPDF: tagged, ...(range ? {PageRange: range} : {})})}`, "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
    return route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}

function glyphTrace(page: ReturnType<PdfDocument["getPage"]>) {
  return page.evaluateDisplayList().glyphs.map(({unicode, charCode, fontName, fontSize, bbox, baselineY, advanceWidth, matrix, color}) =>
    ({unicode, charCode, fontName, fontSize, bbox, baselineY, advanceWidth, matrix, color}));
}

for (const route of ["sync", "command"] as const) {
  it(`preserves recorded visible hyperlink tag ownership and appearance (${route})`, async () => {
    const tagged = await convert(fixture, true, route), plain = await convert(fixture, false, route);
    assert.deepEqual(await inspect(tagged), [reference]);
    const actual = PdfDocument.load(tagged).getPage(0), control = PdfDocument.load(plain).getPage(0);
    assert.deepEqual(glyphTrace(actual), glyphTrace(control));
    assert.deepEqual(actual.evaluateDisplayList().annotations, control.evaluateDisplayList().annotations);
    assert.deepEqual(actual.renderToPng(), control.renderToPng());
    assert.equal((await PDFDocument.load(plain)).catalog.has(PDFName.of("StructTreeRoot")), false);
  });
  it(`keeps wrapped hyperlink fragments with their annotations (${route})`, async () => {
    const run = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
    const input = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Before ")}<w:hyperlink r:id="link">${run("RedBlue ".repeat(40).trim())}</w:hyperlink>${run(" After")}</w:p></w:body></w:document>`),
      "word/_rels/document.xml.rels": new TextEncoder().encode('<Relationships><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/link" TargetMode="External"/></Relationships>')
    });
    const bytes = await convert(input, true, route), rows = (await inspect(bytes)).flat();
    assert.equal(rows.filter(row => row.role === "Link").map(row => row.text).join("").replaceAll(" ", ""), "RedBlue".repeat(40));
    assert.equal(rows.filter(row => row.role === "P").map(row => row.text).join("").replaceAll(" ", ""), "BeforeAfter");
    assert.ok(PdfDocument.load(bytes).getPage(0).evaluateDisplayList().annotations.length > 1);
  });
  for (const same of [false, true]) it(`keeps ${same ? "same" : "different"} adjacent URI ownership through ordered repeated pages (${route})`, async () => {
    const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
    const paragraph = (name: string, pageBreak = "") => `<w:p><w:pPr>${pageBreak}</w:pPr>${run(name)}<w:hyperlink r:id="red">${run("Red")}</w:hyperlink><w:hyperlink r:id="${same ? "red" : "blue"}">${run("Blue")}</w:hyperlink>${run(" After")}</w:p>`;
    const input = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("First ")}${paragraph("Second ", "<w:pageBreakBefore/>")}</w:body></w:document>`),
      "word/_rels/document.xml.rels": new TextEncoder().encode(`<Relationships>${["red", "blue"].map(id => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/${id}" TargetMode="External"/>`).join("")}</Relationships>`)
    });
    const tagged = await convert(input, true, route, "2,1,2"), plain = await convert(input, false, route, "2,1,2");
    const rows = await inspect(tagged);
    for (const [page, name] of ["Second ", "First ", "Second "].entries()) {
      assert.equal(rows[page]!.map(row => row.text).join(""), name + "RedBlue After");
      assert.equal(rows[page]!.filter(row => row.role === "P").map(row => row.text).join(""), name + " After");
      const links = rows[page]!.filter(row => row.role === "Link");
      assert.equal(links.map(row => row.text).join(""), "RedBlue");
      assert.deepEqual(links.flatMap(row => [...row.text].map(() => row.uri)), [..."Red"].map(() => "https://example.org/red").concat([..."Blue"].map(() => `https://example.org/${same ? "red" : "blue"}`)));
      const actual = PdfDocument.load(tagged).getPage(page), control = PdfDocument.load(plain).getPage(page);
      assert.deepEqual(glyphTrace(actual), glyphTrace(control));
      assert.deepEqual(actual.evaluateDisplayList().annotations, control.evaluateDisplayList().annotations);
    }
  });
}

for (const failure of ["storage", "cancellation", "output limit"] as const) it(`keeps tagged hyperlink output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.docx", fixture); await writeFuseFile(fs, "/input.pdf", previous);
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (new TextDecoder().decode(bytes).includes("/S /Link")) {
      injected = true;
      if (failure === "storage") throw new Error("tag storage failed");
      if (failure === "cancellation") controller.abort();
    }
    await write.call(this, position, bytes);
  });
  try {
    const run = async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", 'pdf:writer_pdf_Export:{"UseTaggedPDF":true}', "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "storage") assert.equal((await run()).exitCode, 1);
    else await assert.rejects(run, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), fixture); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
