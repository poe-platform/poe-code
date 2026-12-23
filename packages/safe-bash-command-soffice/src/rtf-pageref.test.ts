import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PDFDocument, PDFArray, PDFDict, PDFName} from "pdf-lib";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-pageref.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
type Route = "sync" | "async" | "file" | "command";
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, to: string, route: Route, from = "rtf") {
  const original = input.slice(), files = new Map([[`/input.${from}`, input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${from}`, input);
    const args = ["--headless", "--convert-to", to, `/input.${from}`];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, `/input.${from}`), original);
    return route === "sync" || route === "async" ? files.get(`/input.${to}`)! : await readFuseFile(fs, `/input.${to}`);
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function editable(bytes: Uint8Array, format: string, expected: string[]) {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get(format === "docx" ? "word/document.xml" : "content.xml")!), {retainContent: true});
  const nodes = [...elements(root)];
  if (format === "docx") {
    assert.deepEqual(nodes.filter(n => n.localName === "instrText").map(n => n.text.trim()), ["PAGEREF Target \\h"]);
    assert.deepEqual(nodes.filter(n => n.localName === "fldChar").map(n => attr(n, "fldCharType")), ["begin", "separate", "end"]);
    assert.equal(nodes.some(n => attr(n, "fldLock") !== undefined), false);
    assert.deepEqual(nodes.filter(n => n.name === "w:p").map(n => [...elements(n)].filter(n => n.name === "w:t").map(n => n.text).join("")), expected);
    assert.ok(nodes.some(n => n.localName === "bookmarkStart" && attr(n, "name") === "Target"));
  } else {
    const fields = nodes.filter(n => n.name === "text:bookmark-ref");
    assert.equal(fields.length, 1);
    assert.equal(attr(fields[0]!, "reference-format"), "page");
    assert.equal(attr(fields[0]!, "ref-name"), "Target");
    assert.equal([...elements(fields[0]!)].map(n => n.text).join(""), expected[0]!.slice(11, -1));
    assert.ok(nodes.some(n => n.localName === "bookmark-start" && attr(n, "name") === "Target"));
  }
}
async function pdf(bytes: Uint8Array, expected: string[], page: number) {
  const document = PdfDocument.load(bytes);
  assert.equal(document.pageCount, page);
  assert.equal(Array.from({length: document.pageCount}, (_, i) => document.getPage(i).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).join(""), expected.join(""));
  const links = await PDFDocument.load(bytes), annotations = links.getPage(0).node.Annots();
  assert.equal(annotations?.size(), 1);
  const link = annotations!.lookup(0, PDFDict), destination = link.has(PDFName.of("Dest")) ? link.lookup(PDFName.of("Dest"), PDFArray) : link.lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("D"), PDFArray);
  assert.equal(destination.get(0).toString(), links.getPage(page - 1).ref.toString());
}
// Recorded Matbee WASM behavior: even fldlock is recalculated and exported
// without a lock; an implicit hyperlink is normalized to an explicit \\h.
for (const route of ["sync", "file"] as const) for (const sample of reference.cases.filter(sample => route !== "sync" || sample.format === "docx"))
it(`retains and evaluates recorded PAGEREF ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), page = sample.name.endsWith("page2") ? 2 : 1;
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  editable(await convert(input, sample.format, route), sample.format, sample.paragraphs);
  assert.equal(decode(await convert(input, "txt", route)).trim().split("\n")[0], sample.paragraphs[0]);
  await pdf(await convert(input, "pdf", route), sample.paragraphs, page);
});
for (const route of ["async", "command"] as const) it(`exposes live PAGEREF through ${route}`, async () => {
  const sample = reference.cases[1]!;
  editable(await convert(encode(sample.rtf), "docx", route), "docx", sample.paragraphs);
});
for (const route of ["sync", "file"] as const) it(`keeps literal digits and PAGE/NUMPAGES separate from PAGEREF (${route})`, async () => {
  const input = encode(String.raw`{\rtf1 Literal 99. {\field{\*\fldinst PAGE}{\fldrslt 99}}/{\field{\*\fldinst NUMPAGES}{\fldrslt 99}}. {\field{\*\fldinst PAGEREF "Target" \\h}{\fldrslt {\b 9}9}}\par\page{\*\bkmkstart Target}Target{\*\bkmkend Target}}`);
  const bytes = await convert(input, "pdf", route), document = PdfDocument.load(bytes);
  assert.equal(document.pageCount, 2);
  assert.equal(document.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Literal 99. 1/2. 2");
});

for (const route of ["sync", "file"] as const) it(`requires a matching bookmark and leaves ordinary cached text alone (${route})`, async () => {
  const field = String.raw`{\field{\*\fldinst PAGEREF Missing}{\fldrslt 99}}`;
  const bytes = await convert(encode(String.raw`{\rtf1 Reference: ${field}.\par{\*\bkmkstart Target}Final wording{\*\bkmkend Target}}`), "txt", route);
  assert.equal(decode(bytes).split("\n")[0], "Reference: Error: Reference source not found.");
  const plain = await convert(encode(String.raw`{\rtf1 Reference: 99.\par{\*\bkmkstart Target}Final wording{\*\bkmkend Target}}`), "txt", route);
  assert.equal(decode(plain).split("\n")[0], "Reference: 99.");
});
for (const route of ["sync", "file"] as const) it(`resolves PAGEREF after automatic pagination (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\paperh2880\margt360\margb360 Reference: {\field{\*\fldinst PAGEREF Target}{\fldrslt 99}}.\par ${String.raw`Middle paragraph.\par `.repeat(16)}{\*\bkmkstart Target}Final wording{\*\bkmkend Target}}`);
  const document = PdfDocument.load(await convert(input, "pdf", route));
  assert.ok(document.pageCount > 1);
  const text = Array.from({length: document.pageCount}, (_, i) => document.getPage(i).evaluateDisplayList().glyphs.map(g => g.unicode).join(""));
  const targetPage = text.findIndex(value => value.includes("Final wording")) + 1;
  assert.ok(text[0]!.startsWith(`Reference: ${targetPage}.`));
  assert.equal(decode(await convert(input, "txt", route)).split("\n")[0], `Reference: ${targetPage}.`);
});
for (const format of ["docx", "odt", "pdf", "txt"] as const)
for (const mode of ["cancel", "output limit", "publish"] as const)
it(`keeps PAGEREF output atomic and releases scratch storage: ${format} ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  t.after(() => fs.destroy());
  const input = encode(reference.cases[4]!.rtf), saved = encode("previous document");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${format}`, saved);
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "publish") throw new Error(mode);
      if (mode === "cancel") controller.abort();
      return fs.publish!(...args);
    }
  };
  await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: backing, ...sinks, signal: controller.signal,
    limits: mode === "output limit" ? {maxOutputBytes: 1} : {}}));
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, `/input.${format}`), saved);
  assert.equal(scratch.size, 0);
});
