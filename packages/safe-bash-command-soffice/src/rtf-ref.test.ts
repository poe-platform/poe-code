import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PDFDocument, PDFArray, PDFDict, PDFName} from "pdf-lib";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-ref.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "instrText") return "";
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
type Route = "sync" | "async" | "file" | "command";
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, format: string, route: Route) {
  const original = input.slice(), args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.rtf"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get(`/output/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}


// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. fldlock is observed to be ignored:
// PDF recalculates; editable formats and TXT retain the old cache.
for (const route of ["command", "sync"] as const) for (const sample of cases.filter(sample => route !== "sync" || sample.name.startsWith("docx-")))
it(`retains live RTF REF and its editable cache: ${sample.name} (${route})`, async () => {
  const format = sample.name.startsWith("docx-") ? "docx" : "odt", input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = await convert(input, format, route);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(text), sample.paragraphs);
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), sample.instructions.map(value => value.trim()));
  if (format === "docx") {
    assert.deepEqual(nodes.filter(node => node.localName === "fldChar").map(node => attr(node, "fldCharType")), sample.fields.filter(field => field.kind === "fldChar").map(field => "fldCharType" in field.attributes ? field.attributes.fldCharType : undefined));
    assert.ok(nodes.every(node => attr(node, "fldLock") === undefined));
  } else assert.deepEqual(nodes.filter(node => node.localName === "bookmark-ref").map(node => ({target: attr(node, "ref-name"), format: attr(node, "reference-format"), cache: text(node)})), sample.fields.flatMap(field => "ref-name" in field.attributes ? [{target: field.attributes["ref-name"], format: field.attributes["reference-format"], cache: field.text}] : []));
});

for (const route of ["command", "sync"] as const) for (const sample of cases)
it(`evaluates RTF REF only for PDF: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), output = await convert(input, "pdf", route);
  assert.equal(PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), sample.pdfText.split("\n").join(""));
  const pdf = await PDFDocument.load(output), annotations = pdf.getPage(0).node.Annots();
  assert.equal(annotations?.size() ?? 0, sample.pdfLinks.length);
  if (sample.pdfLinks.length) {
    const annotation = annotations!.lookup(0, PDFDict);
    const destination = annotation.has(PDFName.of("Dest")) ? annotation.lookup(PDFName.of("Dest"), PDFArray)
      : annotation.lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("D"), PDFArray);
    assert.equal(destination.get(0).toString(), pdf.getPage(0).ref.toString());
  }
  assert.equal(decode(await convert(input, "txt", route)).split("\n")[0], sample.paragraphs[0]);
});

for (const route of ["async", "file"] as const) it(`exposes REF semantics through the ${route} API`, async () => {
  const input = encode(cases.find(sample => sample.name === "docx-ref-stale")!.rtf);
  const docx = decode(readZipArchiveEntries(await convert(input, "docx", route)).get("word/document.xml"));
  assert.ok(docx.includes(" REF Target \\h "));
  const pdf = PdfDocument.load(await convert(input, "pdf", route));
  assert.ok(pdf.getPage(0).extractText().includes("Final wording"));
  assert.ok(!pdf.getPage(0).extractText().includes("Earlier wording"));
});

for (const route of ["command", "sync"] as const) it(`retains empty, split and repeated REF caches (${route})`, async () => {
  const input = encode(String.raw`{\rtf1 {\field{\*\fldinst REF "Target Name"}{\fldrslt }} / {\field{\*\fldinst REF "Target Name" \\h}{\fldrslt Old  {\b bold} cache}}.\par Before {\*\bkmkstart Target Name}New value{\*\bkmkend Target Name} after.}`);
  const output = await convert(input, "docx", route);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true}))];
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), ['REF "Target Name" \\h', 'REF "Target Name" \\h']);
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(text), [" / Old  bold cache.", "Before New value after."]);
  assert.equal(nodes.filter(node => node.localName === "r" && node.children.some(child => child.localName === "rPr" && child.children.some(child => child.localName === "b"))).map(text).join(""), "bold");
  const pdf = PdfDocument.load(await convert(input, "pdf", route));
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "New value / New value.Before New value after.");
  if (route === "command") {
    const odt = await convert(input, "odt", route), nodes = [...elements(parseXml(decode(readZipArchiveEntries(odt).get("content.xml")), {retainContent: true}))];
    assert.deepEqual(nodes.filter(node => node.localName === "bookmark-ref").map(text), ["", "Old  bold cache"]);
  }
});

for (const route of ["command", "sync"] as const) it(`keeps unrelated and unsupported RTF instructions opaque (${route})`, async () => {
  const instructions = ["REF", 'REF "unterminated', String.raw`REF Target \\p`, String.raw`REF Target \\n`, 'REF "Target"junk', "REF " + "X".repeat(257)];
  const input = encode(String.raw`{\rtf1 ` + instructions.map(instruction => String.raw`{\field{\*\fldinst ${instruction}}{\fldrslt Cache}}`).join(" ") + "}");
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(await convert(input, "docx", route)).get("word/document.xml")), {retainContent: true}))];
  assert.equal(nodes.filter(node => node.localName === "instrText").length, 0);
  assert.equal(nodes.filter(node => node.localName === "p").map(text).join(""), instructions.map(() => "Cache").join(" "));
});


for (const route of ["command", "sync"] as const) it(`requires a matching REF bookmark (${route})`, async () => {
  const input = encode(String.raw`{\rtf1 Reference: {\field{\*\fldinst REF Missing}{\fldrslt Old wording}}.\par{\*\bkmkstart Target}Final wording{\*\bkmkend Target}}`);
  const pdf = PdfDocument.load(await convert(input, "pdf", route));
  assert.ok(pdf.getPage(0).extractText().includes("Error: Reference source not found."));
  assert.equal(decode(await convert(input, "txt", route)).split("\n")[0], "Reference: Old wording.");
});

it("streams REF targets across source and storage boundaries", async t => {
  const target = "A ".repeat(1024) + "Omega", input = encode(String.raw`{\rtf1\fs8 {\field{\*\fldinst REF Target}{\fldrslt Old}}\par {\*\bkmkstart Target}${target}{\*\bkmkend Target}}`);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const pdf = PdfDocument.load(await convert(input, "pdf", "command"));
  const actual = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("")).join("");
  assert.equal(actual.split(" ").join(""), (target + target).split(" ").join(""));
});

for (const format of ["docx", "pdf"] as const) for (const mode of ["cancel", "output-limit"] as const)
it(`keeps REF publication atomic and releases storage: ${format} ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel REF");
  const input = encode(cases.find(sample => sample.name === "docx-ref-stale")!.rtf), saved = encode("previous output");
  const scratch = new Set<unknown>(), create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);}
  };
  let reached = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (format === "docx" ? decode(bytes).includes(" REF Target") : new TextDecoder("utf-16le").decode(bytes).includes("Final wording")) {
      reached = true; if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${format}`, saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {
      filesystem, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {}, ...sinks
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    if (mode === "cancel") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), saved);
  } finally {await fs.destroy();}
});
