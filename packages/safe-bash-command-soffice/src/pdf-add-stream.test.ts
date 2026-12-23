import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream} from "pdf-lib";
import {PdfDocument, dictGet, serializeCosNodeBytes} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

import {PagedStorage} from "@poe-code/safe-fs/storage";
import {retainPdfSource} from "./pdf-add-stream.js";

const oracle = JSON.parse(readFileSync(new URL("./fixtures/pdf-add-stream/wasm.json", import.meta.url), "utf8")) as {
  attachmentName: string; mime: string; cases: {name: string; input: string; inputSHA256: string; paragraphs: string[]; pages: string[]}[];
};
const encode = (text: string) => new TextEncoder().encode(text);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
async function attachment(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  const names = pdf.catalog.lookupMaybe(PDFName.of("Names"), PDFDict)?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict)?.lookup(PDFName.of("Names"), PDFArray);
  const trailer = dictGet(PdfDocument.load(bytes).cos.revisions.at(-1)!.trailer, "AdditionalStreams");
  if (!names) {assert.equal(trailer, undefined); return;}
  assert.equal(names.size(), 2);
  assert.equal(names.lookup(0, PDFString).decodeText(), oracle.attachmentName);
  const file = names.lookup(1, PDFDict);
  assert.equal(file.lookup(PDFName.of("F"), PDFString).decodeText(), oracle.attachmentName);
  const embedded = file.lookup(PDFName.of("EF"), PDFDict);
  const stream = embedded.lookup(PDFName.of("F"));
  assert.ok(stream instanceof PDFRawStream);
  assert.equal(stream.dict.lookup(PDFName.of("Subtype"), PDFName).decodeText(), oracle.mime);
  assert.equal(trailer?.kind, "array");
  if (trailer?.kind === "array") {
    assert.equal(trailer.items[0]?.kind === "name" && trailer.items[0].decoded, oracle.mime);
    assert.equal(trailer.items[1]?.kind === "ref" && `${trailer.items[1].objectNumber} 0 R`, embedded.get(PDFName.of("F"))!.toString());
  }
  return decodePDFRawStream(stream).decode();
}

for (const sample of oracle.cases) it(`embeds a complete editable ODT for recorded ${sample.name} Word input`, async t => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-add-stream/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const extension = sample.input.split(".").at(-1), source = `/documents/input.${extension}`;
  const fs = createMemoryFuseFileSystem();
  t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch attachment links");});
  try {
    await mkdirFusePath(fs, "/documents");
    await writeFuseFile(fs, source, input);
    const convert = async (options?: Record<string, unknown>) => {
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", options ? `pdf:writer_pdf_Export:${JSON.stringify(options)}` : "pdf", "--outdir", "/output", source]),
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, source), input);
      return readFuseFile(fs, "/output/input.pdf");
    };
    const plain = await convert(), baseline = PdfDocument.load(plain);
    assert.equal(await attachment(plain), undefined);
    assert.deepEqual(baseline.getPages().map(page => page.extractText().trim()), sample.pages);
    const disabled = await convert({IsAddStream: {type: "boolean", value: "false"}});
    assert.equal(await attachment(disabled), undefined);
    assert.deepEqual(PdfDocument.load(disabled).getPages().map(page => page.getRawContentStream()), baseline.getPages().map(page => page.getRawContentStream()));
    for (const range of sample.name === "pages" ? [undefined, "2"] : [undefined]) {
      const selection = range ? {PageRange: {type: "string", value: range}} : {};
      const control = range ? await convert(selection) : plain;
      const hybrid = await convert({...selection, IsAddStream: {type: "boolean", value: "true"}});
      const odt = await attachment(hybrid);
      assert.ok(odt);
      assert.notDeepEqual(odt, input, "serialize the document, not a copy of the input ZIP");
      const parts = readZipArchiveEntries(odt);
      assert.equal(new TextDecoder().decode(parts.get("mimetype")), oracle.mime);
      assert.ok(parts.has("styles.xml") && parts.has("META-INF/manifest.xml"));
      const content = [...elements(parseXml(new TextDecoder().decode(parts.get("content.xml"))))];
      assert.deepEqual(content.filter(node => node.name === "text:p" || node.name === "text:h").map(text), sample.paragraphs);
      assert.deepEqual(content.filter(node => node.name === "text:a").map(node => node.attributes.find(a => a.name === "xlink:href")?.value),
        sample.name === "pages" ? [] : ["file:///documents/manual.odt", "file:///documents/guides/Guide%20One.odt#intro", "file:///shared/appendix.docx#section-1", "file:///documents/reference.odt#overview", "https://example.test/docs/reference.odt#overview", "file:///documents/reports/report.pdf#page=2", "#Summary"]);
      const actual = PdfDocument.load(hybrid), expected = PdfDocument.load(control);
      assert.equal(actual.pageCount, expected.pageCount);
      for (let page = 0; page < actual.pageCount; page++) {
        assert.equal(actual.getPage(page).extractText(), expected.getPage(page).extractText());
        for (const scale of [1, 2]) assert.deepEqual(actual.getPage(page).renderToPng({scale}), expected.getPage(page).renderToPng({scale}));
      }
      assert.deepEqual(serializeCosNodeBytes(actual.cos.resolve(actual.cos.infoRef)!), serializeCosNodeBytes(expected.cos.resolve(expected.cos.infoRef)!));
      const files = new Map([["/reopened.odt", odt]]);
      const result = await runSofficeCli(["--convert-to", "pdf", "/reopened.odt"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const reopened = PdfDocument.load(files.get("/reopened.pdf")!);
      assert.deepEqual(reopened.getPages().map(page => page.extractText().trim()), sample.pages, "selected PDF pages retain the full editable source");
      if (extension === "docx") {
        // Keep the existing editable writer's fidelity: the attachment must
        // reopen exactly like its ordinary ODT export, independently of range.
        const direct = new Map([["/direct.docx", input]]);
        assert.equal((await runSofficeCli(["--convert-to", "odt", "/direct.docx"], direct)).exitCode, 0);
        assert.equal((await runSofficeCli(["--convert-to", "pdf", "/direct.odt"], direct)).exitCode, 0);
        const control = PdfDocument.load(direct.get("/direct.pdf")!);
        for (let page = 0; page < reopened.pageCount; page++)
          assert.deepEqual(reopened.getPage(page).renderToPng(), control.getPage(page).renderToPng());
      }
    }
  } finally {await fs.destroy();}
});

it("retains editable hidden text and capitalization instead of the PDF display model", async () => {
  const input = createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:caps/></w:rPr><w:t>Mixed case</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden source</w:t></w:r></w:p></w:body></w:document>')});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"IsAddStream":true,"UseTaggedPDF":true,"ExportBookmarksToPDFDestination":true}', "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.pdf")!, odt = await attachment(output);
  assert.ok(odt);
  const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(odt).get("content.xml")));
  assert.ok([...elements(root)].filter(node => node.name === "text:p").map(text).join("").includes("Mixed caseHidden source"));
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.extractText().trim(), "MIXED CASE");
  assert.ok(dictGet(pdf.cos.resolveDict(pdf.cos.rootRef)!, "StructTreeRoot"));
});

for (const mode of ["cancel", "storage-failure", "output-limit"] as const)
it(`preserves source and destination and cleans storage on hybrid ${mode}`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-add-stream/three-pages.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("stop hybrid source serialization");
  const previous = encode("existing PDF"), write = PagedStorage.prototype.write;
  let serialized = false, stderr = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes(oracle.mime)) {
      serialized = true;
      if (mode === "cancel") {controller.abort(reason); controller.signal.throwIfAborted();}
      if (mode === "storage-failure") throw reason;
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.pdf", previous);
    const run = runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"IsAddStream":true}', "/source.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (mode === "storage-failure") {
      assert.equal((await run).exitCode, 1);
      assert.ok(stderr.includes(reason.message), stderr);
    } else await assert.rejects(run, error => mode === "cancel" ? error === reason : error instanceof RangeError);
    assert.ok(serialized, "exercise editable ODT serialization");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await fs.destroy();}
});

it("streams a large editable source in bounded storage chunks", async t => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const input = createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' + "Editable source ".repeat(2500) + '</w:t></w:r></w:p></w:body></w:document>')});
  try {
    const position = storage.allocate(input.length);
    for (let at = 0; at < input.length; at += 16384) await storage.write(position + at, input.subarray(at, at + 16384));
    const read = storage.read.bind(storage), write = storage.write.bind(storage);
    t.mock.method(storage, "read", async (at: number, length: number) => {assert.ok(length <= 16384, `read ${length}`); return read(at, length);});
    t.mock.method(storage, "write", async (at: number, bytes: Uint8Array) => {assert.ok(bytes.length <= 16384, `write ${bytes.length}`); return write(at, bytes);});
    const archive = await retainPdfSource(storage, {position, size: input.length}, {fs, cwd: "/", env: {}, signal}, "/source.docx", true, '{"IsAddStream":true}');
    assert.ok(archive && archive.size > 32768);
    let length = 0;
    for await (const bytes of archive.read()) {assert.ok(bytes.length <= 16384); length += bytes.length;}
    assert.equal(length, archive.size);
  } finally {await storage.close(); await fs.destroy();}
});

it("retains the hybrid trailer and attachment through PDF/A-3 finalization", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-add-stream/three-pages.docx", import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"IsAddStream":true,"SelectPdfVersion":3}', "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(await attachment(files.get("/source.pdf")!));
});

it("directs synchronous hybrid exports to the asynchronous Word API", () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-add-stream/three-pages.docx", import.meta.url)));
  const previous = encode("existing PDF"), files = new Map([["/source.docx", input], ["/source.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", 'pdf:writer_pdf_Export:{"IsAddStream":true}', "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous"), result.stderr);
  assert.deepEqual(files.get("/source.pdf"), previous);
});
