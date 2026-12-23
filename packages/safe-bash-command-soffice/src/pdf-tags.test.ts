import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from "pdf-lib";
import { PdfDocument, dictGet, encodePng, parseContentOperators, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("./fixtures/pdf-tags.docx", import.meta.url)));
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
const pages = document(paragraph("Overview", '<w:pStyle w:val="Heading1"/>') + paragraph("First paragraph")
  + paragraph("Details", '<w:pStyle w:val="Heading2"/><w:pageBreakBefore/>') + paragraph("Second paragraph")
  + paragraph("Conclusion", '<w:pStyle w:val="Heading1"/><w:pageBreakBefore/>') + paragraph("Third paragraph"));

const imageDescriptions = [
  ['descr="Red square"', "Red square"],
  ['descr="赤い四角 🟥 &amp; café"', "赤い四角 🟥 & café"],
  ['title="Diagram" descr="Red (square) &amp; blue"', "Diagram - Red (square) & blue"],
  ['title="Title only"', "Title only"],
  ["", undefined]
] as const;
function imageDocument(descriptions: readonly (readonly [string, string | undefined])[] = imageDescriptions) {
  const image = (properties: string, index: number) => `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><wp:docPr id="${index + 1}" name="Picture ${index + 1}" ${properties}/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const body = descriptions.map(([properties], index) => paragraph(`Before ${index}`, index === 2 ? "<w:pageBreakBefore/>" : "") + image(properties, index) + paragraph(`After ${index}`)).join("");
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`),
    "word/_rels/document.xml.rels": new TextEncoder().encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": encodePng({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255)})
  });
}

async function inspect(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes), parsed = PdfDocument.load(bytes);
  assert.equal(pdf.catalog.lookup(PDFName.of("MarkInfo"), PDFDict).lookup(PDFName.of("Marked"), PDFBool).asBoolean(), true);
  const rootRef = pdf.catalog.get(PDFName.of("StructTreeRoot"));
  const root = pdf.context.lookup(rootRef, PDFDict);
  const documentRef = root.lookup(PDFName.of("K"), PDFArray).get(0);
  const document = pdf.context.lookup(documentRef, PDFDict);
  assert.equal(document.lookup(PDFName.of("S"), PDFName).decodeText(), "Document");
  assert.equal(document.get(PDFName.of("P")), rootRef);
  const kids = document.lookup(PDFName.of("K"), PDFArray);
  const parents = root.lookup(PDFName.of("ParentTree"), PDFDict).lookup(PDFName.of("Nums"), PDFArray);
  const result: {role: string; page: number; text: string; alt?: string | undefined}[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < kids.size(); index++) {
    const ref = kids.get(index);
    assert.ok(ref instanceof PDFRef);
    const element = pdf.context.lookup(ref, PDFDict);
    assert.equal(element.get(PDFName.of("P")), documentRef);
    const page = pdf.getPages().findIndex(page => page.ref === element.get(PDFName.of("Pg")));
    assert.ok(page >= 0, "structure points to a retained output page");
    const mcid = element.lookup(PDFName.of("K"), PDFNumber).asNumber();
    const key = pdf.getPage(page).node.lookup(PDFName.of("StructParents"), PDFNumber).asNumber();
    let parent: PDFArray | undefined;
    for (let i = 0; i < parents.size(); i += 2) if (parents.lookup(i, PDFNumber).asNumber() === key) parent = parents.lookup(i + 1, PDFArray);
    assert.equal(parent?.get(mcid), ref, "parent tree maps MCID back to the same element");
    const matches: {tag: string; chunks: Uint8Array[]}[] = [];
    let active: typeof matches[number] | undefined;
    for (const command of parseContentOperators(parsed.getPage(page).getRawContentStream())) {
      if (command.operator === "BDC") {
        const properties = command.operands[1], tag = command.operands[0];
        const id = properties?.kind === "dict" ? dictGet(properties, "MCID") : undefined;
        if (id?.kind === "number" && id.value === mcid && tag?.kind === "name") {
          active = {tag: tag.decoded, chunks: []}; matches.push(active);
        }
      } else if (command.operator === "EMC") active = undefined;
      else if (active) {
        for (const operand of command.operands) active.chunks.push(serializeCosNodeBytes(operand), Buffer.from(" "));
        active.chunks.push(Buffer.from(command.operator + "\n"));
      }
    }
    assert.equal(matches.length, 1, "element refers to exactly one marked-content sequence");
    const node = matches[0]!;
    const role = element.lookup(PDFName.of("S"), PDFName).decodeText();
    assert.equal(node.tag, role);
    const keyMcid = `${page}:${mcid}`;
    assert.equal(seen.has(keyMcid), false); seen.add(keyMcid);
    const textPage = parsed.getPage(page);
    const original = textPage.getRawContentStream();
    textPage.setRawContentStream(Buffer.concat(node.chunks));
    const text = textPage.extractText().trim();
    textPage.setRawContentStream(original);
    if (role === "Figure") {
      const operators = parseContentOperators(Buffer.concat(node.chunks));
      const draws = [...operators].filter(command => command.operator === "Do");
      assert.equal(draws.length, 1, "Figure encloses the actual image invocation");
      const name = draws[0]!.operands[0];
      assert.ok(name?.kind === "name");
      const resources = parsed.getPage(page).pageDict;
      const xobjects = parsed.cos.resolveDict(dictGet(parsed.cos.resolveDict(dictGet(resources, "Resources"))!, "XObject"))!;
      const object = parsed.cos.resolve(dictGet(xobjects, name.decoded)!);
      assert.ok(object?.kind === "stream");
      const subtype = dictGet(object.dict, "Subtype");
      assert.ok(subtype?.kind === "name");
      assert.equal(subtype.decoded, "Image");
      const alt = element.get(PDFName.of("Alt"));
      assert.ok(alt === undefined || alt instanceof PDFString || alt instanceof PDFHexString);
      result.push({role, page, text, alt: alt?.decodeText()});
    } else {
      assert.ok(text.length, "tag encloses actual text");
      result.push({role, page, text});
    }
  }
  for (let page = 0; page < pdf.getPageCount(); page++) {
    const key = pdf.getPage(page).node.lookup(PDFName.of("StructParents"), PDFNumber).asNumber();
    assert.equal(parents.lookup(page * 2, PDFNumber).asNumber(), key);
    const count = parents.lookup(page * 2 + 1, PDFArray).size();
    assert.equal(count, result.filter(entry => entry.page === page).length);
  }
  return result;
}

for (const route of ["sync", "async", "command"] as const) {
  async function convert(input: Uint8Array, filter: Record<string, unknown>) {
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(filter)}`, "/input.docx"];
    let stderr = "";
    try {
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), original);
      return route === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!;
    } finally { await fs.destroy(); }
  }
  it(`honors true/false UseTaggedPDF on the reported DOCX (${route})`, async () => {
    for (const value of ["true", true, "false", false, undefined]) {
      const bytes = await convert(value === "true" ? fixture : document(paragraph("Tagged paragraph")), value === undefined ? {PageRange: "1"} : {UseTaggedPDF: {type: "boolean", value}});
      if (value === "true" || value === true) assert.deepEqual(await inspect(bytes), [{role: "P", page: 0, text: value === "true" ? "Tagged PDF marker" : "Tagged paragraph"}]);
      else {
        const pdf = await PDFDocument.load(bytes);
        assert.equal(pdf.catalog.has(PDFName.of("StructTreeRoot")), false);
        assert.equal(pdf.catalog.has(PDFName.of("MarkInfo")), false);
      }
    }
  });
  for (const [range, order] of [[undefined, [0, 1, 2]], ["2", [1]], ["3-1", [2, 1, 0]], ["2,1,2", [1, 0, 1]]] as const)
    it(`keeps heading/paragraph reading order and page links for ${range ?? "all pages"} (${route})`, async () => {
      const bytes = await convert(pages, {UseTaggedPDF: {type: "boolean", value: "true"}, ...(range ? {PageRange: {value: range}} : {})});
      const entries = [["H1", "Overview", "First paragraph"], ["H2", "Details", "Second paragraph"], ["H1", "Conclusion", "Third paragraph"]];
      assert.deepEqual(await inspect(bytes), order.flatMap((source, page) => [
        {role: entries[source]![0], page, text: entries[source]![1]}, {role: "P", page, text: entries[source]![2]}
      ]));
    });
  it(`keeps wrapped paragraphs together and preserves page appearance (${route})`, async () => {
    const input = document(paragraph("Wrapped paragraph ".repeat(25), '<w:shd w:val="clear" w:fill="FFFF00"/>'));
    const tagged = await convert(input, {UseTaggedPDF: true}), plain = await convert(input, {UseTaggedPDF: false});
    assert.equal((await inspect(tagged)).length, 1);
    assert.deepEqual(PdfDocument.load(tagged).getPage(0).renderToPng(), PdfDocument.load(plain).getPage(0).renderToPng());
  });
  for (const range of [undefined, "2,1,2"]) it(`connects image Figure roles and source alternative text (${route}, ${range ?? "all pages"})`, async () => {
    const input = imageDocument(), filter = range ? {PageRange: range} : {};
    const tagged = await convert(input, {...filter, UseTaggedPDF: true}), plain = await convert(input, {...filter, UseTaggedPDF: false});
    const order = range ? [[2, 3, 4], [0, 1], [2, 3, 4]] : [[0, 1], [2, 3, 4]];
    assert.deepEqual(await inspect(tagged), order.flatMap((images, page) => images.flatMap(index => [
      {role: "P", page, text: `Before ${index}`},
      {role: "Figure", page, text: "", alt: imageDescriptions[index]![1]},
      {role: "P", page, text: `After ${index}`}
    ])));
    const taggedPdf = PdfDocument.load(tagged), plainPdf = PdfDocument.load(plain);
    assert.equal(taggedPdf.pageCount, order.length);
    for (let page = 0; page < taggedPdf.pageCount; page++) {
      assert.deepEqual(taggedPdf.getPage(page).evaluateDisplayList().images, plainPdf.getPage(page).evaluateDisplayList().images);
      assert.deepEqual(taggedPdf.getPage(page).renderToPng(), plainPdf.getPage(page).renderToPng());
    }
  });
  if (route !== "sync") it(`tags an inline picture between searchable text runs (${route})`, async () => {
    const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-inline-flow/inline.docx", import.meta.url)));
    const bytes = await convert(input, {UseTaggedPDF: true});
    assert.deepEqual(await inspect(bytes), [
      {role: "P", page: 0, text: "Before"},
      {role: "Figure", page: 0, text: "", alt: undefined},
      {role: "P", page: 0, text: "After"}
    ]);
  });
  if (route === "command") it("streams long Unicode image alternatives within bounded storage writes", async t => {
    const alt = "a".repeat(2047) + "🟥赤い四角".repeat(2500);
    let largest = 0;
    const write = PagedStorage.prototype.write;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      largest = Math.max(largest, bytes.length);
      await write.call(this, position, bytes);
    });
    const bytes = await convert(imageDocument([[`descr="${alt}"`, alt]]), {UseTaggedPDF: true});
    assert.equal((await inspect(bytes)).find(entry => entry.role === "Figure")?.alt, alt);
    assert.ok(largest <= 16384, `largest storage write: ${largest}`);
  });
  it(`connects paragraph continuations only to selected pages (${route})`, async () => {
    const bytes = await convert(document(paragraph("Continuation words ".repeat(400))), {UseTaggedPDF: true, PageRange: "2"});
    const entries = await inspect(bytes);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.role, "P");
    assert.equal(entries[0]!.page, 0);
    assert.ok(entries[0]!.text.includes("Continuation"));
  });
}

for (const failure of ["storage", "cancellation", "output limit"] as const)
for (const [role, input] of [
  ["Figure", imageDocument([['descr="Atomic image"', "Atomic image"]])],
  ["Table", document(paragraph("Tagged paragraph") + "<w:tbl><w:tr><w:tc>" + paragraph("Tagged cell") + "</w:tc></w:tr></w:tbl>")]
] as const)
it(`preserves source and prior destination on tagged PDF ${role} ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);

  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  let injected = false, largest = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largest = Math.max(largest, bytes.length);
    if (new TextDecoder().decode(bytes).includes(`/S /${role}`)) {
      injected = true;
      if (failure === "storage") throw new Error("tag storage failed");
      if (failure === "cancellation") controller.abort();
    }
    await write.call(this, position, bytes);
  });
  let stderr = "";
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  const run = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":"true"}}', "/input.docx"]),
    signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  try {
    if (failure === "storage") { assert.equal((await run()).exitCode, 1); assert.ok(stderr.includes("tag storage failed")); }
    else await assert.rejects(run, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected);
    assert.ok(largest <= 16384, `largest storage write: ${largest}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
