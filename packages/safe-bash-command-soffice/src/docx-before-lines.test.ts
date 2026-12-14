import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { docxParagraphBeforeLines } from "./docx-paragraph-spacing.js";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-before-lines/spans.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
type Route = "sync" | "async" | "file" | "command";
async function convert(input: Uint8Array, format: "pdf" | "odt", route: Route, success = true) {
  const original = input.slice(), previous = encode("existing output"), files = new Map([["/input.docx", input], [`/input.${format}`, previous]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", format, "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, `/input.${format}`, previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, success ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", `input.${format}`].sort());
    const output = route === "sync" || route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    if (!success) {
      assert.ok(("stderr" in result ? result.stderr : stderr).includes("Invalid DOCX paragraph spacing"));
      assert.deepEqual(output, previous);
    }
    return output;
  } finally {await fs.destroy();}
}
function edit(input: Uint8Array, from: string, to: string) {
  const parts = readZipArchiveEntries(input), xml = decode(parts.get("word/document.xml"));
  assert.ok(xml.includes(from));
  parts.set("word/document.xml", encode(xml.replaceAll(from, to)));
  return createStoredZipArchive(Object.fromEntries(parts));
}
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-before-lines/${name}.docx`, import.meta.url)));
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;

// Recorded direct-PDF glyphs from LibreOffice WASM (@matbee/libreoffice-converter 2.7.2).
// Origin rounding is independent of paragraph spacing; allow 0.11pt, not pixel parity.
for (const route of ["sync", "command"] as const) for (const sample of cases)
it(`honors direct beforeLines in ${sample.name} (${route})`, async () => {
  const input = await fixture(sample.name), lines = Number(sample.name.split("-")[1]);
  const pdf = await PdfDocument.load(await convert(input, "pdf", route));
  assert.equal(pdf.pageCount, 1);
  const page = await pdf.getPage(0).evaluateDisplayList();
  const glyphs = page.glyphs.filter(glyph => glyph.unicode.trim());
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.spans.map(span => span.text).join(""));
  let index = 0;
  for (const span of sample.spans) {
    assert.ok(Math.abs(glyphs[index]!.matrix[4] - span.x) < 0.11);
    for (const character of span.text) {
      const glyph = glyphs[index++]!;
      assert.equal(glyph.unicode, character);
      assert.equal(glyph.fontName, span.font);
      assert.equal(glyph.fontSize, span.size);
      assert.ok(Math.abs(792 - glyph.baselineY - span.y) < 0.11, `${sample.name}: ${792 - glyph.baselineY} != ${span.y}`);
    }
  }
  if (route === "sync") return; // Editable ODT requires the asynchronous API.
  const odt = readZipArchiveEntries(await convert(input, "odt", route));
  const equivalent = edit(input, `w:beforeLines="${lines}"`, `w:before="${lines * 240 / 100}"`);
  const control = readZipArchiveEntries(await convert(equivalent, "odt", route));
  assert.equal(decode(odt.get("content.xml")), decode(control.get("content.xml")));
  const margins = [...elements(parseXml(decode(odt.get("content.xml"))))].filter(node => node.localName === "paragraph-properties").map(node => attribute(node, "margin-top"));
  assert.ok(margins.includes(`${lines * 12 / 100}pt`));
});

for (const route of ["async", "file"] as const) for (const format of ["pdf", "odt"] as const)
it(`exposes beforeLines through ${route} (${format})`, async () => {
  const input = await fixture("cell-200-12");
  assert.deepEqual(await convert(input, format, route), await convert(edit(input, 'w:beforeLines="200"', 'w:before="480"'), format, route));
});

for (const route of ["sync", "command"] as const) for (const before of [0, 120]) for (const linesFirst of [false, true])
it(`preserves explicit before=${before}, lines first=${linesFirst} (${route})`, async () => {
  const input = await fixture("body-100-12");
  const attributes = [`w:beforeLines="100"`, `w:before="${before}"`];
  if (!linesFirst) attributes.reverse();
  const actual = edit(input, 'w:beforeLines="100"', attributes.join(" "));
  const expected = edit(input, 'w:beforeLines="100"', `w:before="${before}"`);
  for (const format of route === "sync" ? ["pdf"] as const : ["pdf", "odt"] as const) assert.deepEqual(await convert(actual, format, route), await convert(expected, format, route));
});

for (const route of ["sync", "command"] as const)
for (const styleBefore of ["", 'w:before="120"'])
it(`keeps style line counts ignored and preserves twip inheritance ${styleBefore} (${route})`, async () => {
  const input = await fixture("body-100-12"), parts = readZipArchiveEntries(input);
  parts.set("word/styles.xml", encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:before="360" w:beforeLines="200"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:pPr><w:spacing ${styleBefore} w:beforeLines="200"/></w:pPr></w:style></w:styles>`));
  const styled = createStoredZipArchive(Object.fromEntries(parts));
  for (const [direct, before] of [["", styleBefore ? 120 : 360], ['w:beforeLines="0"', 0], ['w:beforeLines="100"', 240]] as const) {
    const actual = edit(styled, 'w:beforeLines="100"', direct);
    const expected = edit(styled, 'w:beforeLines="100"', `w:before="${before}"`);
    assert.deepEqual(await convert(actual, "pdf", route), await convert(expected, "pdf", route));
  }
});

for (const route of ["sync", "command"] as const)
for (const value of ["", "-1", "1.5", "1e2", "NaN", "Infinity", "1789569707", "9007199254740991", "1".repeat(65)])
it(`rejects invalid beforeLines ${value} atomically (${route})`, async () => {
  const input = edit(await fixture("body-100-12"), 'w:beforeLines="100"', `w:beforeLines="${value}"`);
  await convert(input, "pdf", route, false);
});

it("converts hundredths to whole twips within the existing unsigned spacing bound", () => {
  assert.equal(docxParagraphBeforeLines(undefined), undefined);
  for (const [value, twips] of [["0", "0"], ["1", "2"], ["2", "4"], ["99", "237"], [" 100 ", "240"], ["101", "242"], ["1789569706", "4294967294"]])
    assert.equal(docxParagraphBeforeLines(value), twips);
});

for (const failure of ["none", "cancellation", "storage", "output limit"] as const)
it(`keeps beforeLines storage bounded and publication atomic on ${failure}`, async t => {
  const input = await fixture("cell-200-12"), previous = encode("existing PDF"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let written = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); written += bytes.length;
    if (written > 2048) {
      await this.prepare();
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("spacing storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "output limit") await assert.rejects(operation, {message: "Output byte limit exceeded"});
    else if (failure === "storage") await assert.rejects(operation, {message: "spacing storage failed"});
    else assert.equal((await operation).exitCode, 0);
    assert.ok(written > 2048);
    assert.equal(scratch.size, 0, "scratch handles released");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
