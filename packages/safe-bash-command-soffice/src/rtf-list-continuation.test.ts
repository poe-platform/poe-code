import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-continuation.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const paragraphs = ["First item.", "Second item.", "GAP.", "Third item.", "Fourth item.", "AFTER."];
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--convert-to", target, "--outdir", "/output", "/input.rtf"], fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get(`/output/input.${target}`)! : await readFuseFile(fs, `/output/input.${target}`);
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(child => child.kind === "element" ? paragraphText(child) : child.kind === "text" || child.kind === "cdata" ? child.text : "").join("");
}
function attr(node: XmlElement, name: string) {return node.attributes.find(a => a.name === name)?.value;}
function docxNumbers(parts: ReadonlyMap<string, Uint8Array>, body: XmlElement) {
  const numbering = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))], counters = new Map<string, number>();
  return [...elements(body)].filter(node => node.name === "w:p").map(paragraph => {
    const numId = [...elements(paragraph)].find(node => node.name === "w:numId");
    if (!numId) return null;
    const id = attr(numId, "w:val")!;
    const num = numbering.find(node => node.name === "w:num" && attr(node, "w:numId") === id)!;
    const abstractId = attr(num.children.find(node => node.name === "w:abstractNumId")!, "w:val");
    const definition = numbering.find(node => node.name === "w:abstractNum" && attr(node, "w:abstractNumId") === abstractId)!;
    const start = [...elements(num)].find(node => node.name === "w:startOverride") ?? [...elements(definition)].find(node => node.name === "w:start")!;
    const number = counters.get(id) ?? Number(attr(start, "w:val"));
    counters.set(id, number + 1);
    return number;
  });
}
function odtNumbers(body: XmlElement) {
  const flow = [...elements(body)].find(node => node.name === "office:text")!, counters = new Map<string, number>();
  return flow.children.flatMap(node => {
    if (node.name === "text:p") return [null];
    assert.equal(node.name, "text:list");
    const previous = attr(node, "text:continue-list");
    if (previous) assert.ok(counters.has(previous), "continuation links to an earlier list");
    let number = previous ? counters.get(previous)! : 1;
    const result = node.children.map(item => {
      assert.equal(item.name, "text:list-item");
      number = Number(attr(item, "text:start-value") ?? number);
      return number++;
    });
    counters.set(attr(node, "xml:id")!, number);
    return result;
  });
}

// Exact inputs and compact results recorded with LibreOffice WASM
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Different ls selections can share one sequence. GAP and AFTER are ordinary text.
for (const route of ["file", "sync"] as const) for (const sample of cases) if (sample.target !== "odt" || route === "file")
it(`continues RTF lists across ordinary paragraphs: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route);
  if (sample.target === "pdf") {
    const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const expected = paragraphs.map((text, i) => `${sample.numbers[i] === null ? "" : `${sample.numbers[i]}.`}${text}`).join("");
    assert.equal(glyphs.map(g => g.unicode.trim()).join(""), expected.split(" ").join(""));
    const rows = new Map<number, Array<(typeof glyphs)[number]>>();
    for (const glyph of glyphs) {const row = rows.get(glyph.baselineY) ?? []; row.push(glyph); rows.set(glyph.baselineY, row);}
    assert.equal(rows.size, sample.origins!.length);
    for (const [index, row] of [...rows.values()].entries()) for (const [column, expected] of sample.origins![index]!.entries()) {
      const actual = row[column]!;
      assert.equal(actual.unicode, expected.c);
      assert.ok(Math.abs(actual.matrix[4] - expected.x) < 0.02, `${expected.c} x: ${actual.matrix[4]} != ${expected.x}`);
      assert.ok(Math.abs(792 - actual.baselineY - expected.y) < 0.02, `${expected.c} y`);
    }
  } else {
    const parts = readZipArchiveEntries(output);
    const root = parseXml(decode(parts.get(sample.target === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
    const body = [...elements(root)].filter(node => node.name === (sample.target === "docx" ? "w:p" : "text:p"));
    assert.deepEqual(body.map(paragraphText), paragraphs, "labels remain editable metadata, not body text");
    assert.deepEqual(sample.target === "docx" ? docxNumbers(parts, root) : odtNumbers(root), sample.numbers);
    if (sample.target === "odt") {
      const lists = [...elements(root)].filter(node => node.name === "text:list");
      assert.equal(lists.length, 2, "the ordinary gap separates two native list blocks");
      assert.ok(attr(lists[1]!, "text:continue-list"));
    }
  }
});

for (const route of ["async", "command"] as const) it(`continues numbering across a gap through ${route}`, async () => {
  const sample = cases.find(c => c.target === "docx")!;
  assert.equal(decode(await convert(sample.rtf, "txt", route)), "    1. First item.\n    2. Second item.\nGAP.\n    3. Third item.\n    4. Fourth item.\nAFTER.\n");
});

for (const target of ["docx", "odt"] as const)
it(`retains effective sequences when reopening ${target}`, async () => {
  const sample = cases.find(c => c.target === target)!;
  const files = new Map([[`/input.${target}`, await convert(sample.rtf, target, "command")]]);
  const reread = target === "docx" ? "odt" : "docx";
  const result = await runSofficeCli(["--convert-to", reread, `/input.${target}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get(`/input.${reread}`)!);
  const root = parseXml(decode(parts.get(reread === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  assert.deepEqual([...elements(root)].filter(node => node.name === (reread === "docx" ? "w:p" : "text:p")).map(paragraphText), paragraphs);
  assert.deepEqual(reread === "docx" ? docxNumbers(parts, root) : odtNumbers(root), sample.numbers);
});

for (const continuation of ["linked", "implicit", "independent", "restart"] as const)
it(`reopens ${continuation} ODT lists with their effective sequence and editable identity`, async () => {
  const attributes = continuation === "linked" || continuation === "restart" ? 'text:continue-list="first"'
    : `text:continue-numbering="${continuation === "implicit"}"`;
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">
    <office:automatic-styles><text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."/></text:list-style>
    <text:list-style style:name="Other"><text:list-level-style-number text:level="1" text:start-value="7" style:num-format="1" style:num-suffix="."/></text:list-style></office:automatic-styles>
    <office:body><office:text><text:list xml:id="first" text:style-name="L"><text:list-item><text:p>One</text:p></text:list-item><text:list-item><text:p>Two</text:p></text:list-item></text:list>
    <text:p>GAP</text:p><text:list text:style-name="Other"><text:list-item><text:p>Other</text:p></text:list-item></text:list><text:p>GAP</text:p>
    <text:list text:style-name="L" ${attributes}><text:list-item${continuation === "restart" ? ' text:start-value="9"' : ""}><text:p>Three</text:p></text:list-item><text:list-item><text:p>Four</text:p></text:list-item></text:list>
    <text:p>AFTER</text:p></office:text></office:body></office:document-content>`)});
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/input.docx")!);
  const root = parseXml(decode(parts.get("word/document.xml")), {retainContent: true});
  const start = continuation === "independent" ? 1 : continuation === "restart" ? 9 : 3;
  assert.deepEqual(docxNumbers(parts, root), [1, 2, null, 7, null, start, start + 1, null]);
  const ids = [...elements(root)].filter(node => node.name === "w:numId").map(node => attr(node, "w:val"));
  assert.equal(ids[0] === ids[3], continuation === "linked" || continuation === "implicit", "continued items share editable numbering");
});

it("cleans up list continuation storage atomically on cancellation", async t => {
  const sample = cases.find(c => c.target === "odt")!;
  const input = await convert(sample.rtf, "odt", "file");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error("cancelled"), handles = new Set<unknown>();
  const previous = encode("previous DOCX"), write = PagedStorage.prototype.write;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  let serialized = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:numPr>")) {serialized = true; controller.abort(cancelled);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    let diagnostic = "";
    const result = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem, signal: controller.signal, stdout: sinks.stdout, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    await assert.rejects(result, error => error === cancelled);
    assert.ok(serialized);
    assert.equal(diagnostic, "");
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
