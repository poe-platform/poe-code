import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, dictGet, resolvePageFonts} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {OfficeXml} from "./retained-office-xml.js";
import {docxStoryLayout, parseDocxStories} from "./docx-stories.js";
import reference from "./fixtures/docx-story-nonbreaking-hyphen/reference.json" with {type: "json"};

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. FontTools measured the painted
// glyph IDs: all literal/element cases use these ASCII outlines and advances.
// Both ordinary and hard-hyphen positions come from the recorded PDFs.
const source = await readFile(new URL("./fixtures/docx-story-nonbreaking-hyphen/header.docx", import.meta.url));
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
type Sample = typeof reference[number];
function fixture(sample: Sample, kind = "literal", width = 432, split = false) {
  const entries = readZipArchiveEntries(source);
  for (const [name, bytes] of entries) if (name === "word/document.xml" || name === "word/_rels/document.xml.rels" || name === "[Content_Types].xml")
    entries.set(name, encode(decode(bytes).replaceAll(name === "word/document.xml" ? "headerReference" : "header", name === "word/document.xml" ? `${sample.story}Reference` : sample.story).replace('w:right="1800"', `w:right="${Math.round((522 - width) * 20)}"`)));
  let story = decode(entries.get("word/parity-header.xml")).replaceAll("Arial", sample.family).replaceAll("&#8209;", kind === "ascii" ? "-" : "‑");
  if (kind === "element") story = story.replace("‑", "</w:t><w:noBreakHyphen/><w:t>");
  if (split) {
    const properties = `<w:rPr><w:rFonts w:ascii="${sample.family}" w:hAnsi="${sample.family}"/><w:sz w:val="24"/></w:rPr>`;
    const boundary = `</w:t></w:r><w:r>${properties}<w:t xml:space="preserve">`;
    story = story.replace("Keep Alpha", [..."Keep Alpha"].join(boundary)).replace("Beta", boundary + [..."Beta"].join(boundary));
  }
  entries.delete("word/parity-header.xml");
  entries.set(`word/parity-${sample.story}.xml`, encode(story.replaceAll("w:hdr", sample.story === "header" ? "w:hdr" : "w:ftr")));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
function check(pdf: PdfDocument, sample: Sample, positions?: "ascii" | "nonbreaking") {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  const hyphen = glyphs.find(g => g.unicode === "-" || g.unicode === "‑")!;
  assert.ok(hyphen);
  assert.equal(hyphen.unicode, "-");
  assert.equal(hyphen.fontName.split("+").at(-1), sample.glyphs.find(g => g[0] === "-")![1]);
  assert.ok(Math.abs(hyphen.advanceWidth - sample.width) < 1e-6);
  const fonts = resolvePageFonts(pdf.cos, pdf.cos.resolveDict(dictGet(page.pageDict, "Resources")));
  assert.ok([...fonts.values()].some(font => {
    try {assert.deepEqual(font.embeddedTrueType?.getGlyphOutline(45), sample.outline); return true;} catch {return false;}
  }));
  if (positions) {
    const recorded = positions === "ascii" ? sample.glyphs : sample.nonbreakingGlyphs;
    assert.equal(glyphs.length, recorded.length);
    for (const glyph of glyphs) {
      const expected = recorded.find(g => g[0] === glyph.unicode && Math.abs((g[3] as number[])[0]! - glyph.matrix[4]) < 0.0001 && Math.abs(792 - (g[3] as number[])[1]! - glyph.baselineY) < 0.0001);
      assert.ok(expected, `${glyph.unicode} at ${glyph.matrix[4]}, ${glyph.baselineY}`);
      assert.equal(glyph.fontName.split("+").at(-1), expected[1]);
      assert.equal(glyph.fontSize, expected[2]);
    }
  }
}
for (const route of ["sync", "async"] as const) for (const sample of reference) for (const kind of ["literal", "element", "ascii"])
it(`paints ${sample.story} ${sample.family} ${kind} (${route})`, async () => {
  check(await convert(fixture(sample, kind), route), sample, kind === "ascii" ? "ascii" : "nonbreaking");
});
for (const route of ["file", "command"] as const) for (const story of ["header", "footer"])
it(`paints ${story} hyphens through ${route}`, async () => {
  const sample = reference.find(r => r.story === story)!;
  check(await convert(fixture(sample), route), sample, "nonbreaking");
});
for (const route of ["sync", "async"] as const) for (const sample of reference) for (const kind of ["literal", "element"]) for (const width of [80, 432])
it(`keeps ${width}pt ${sample.story} ${sample.family} ${kind} together across runs (${route})`, async () => {
  const input = fixture(sample, kind, width, true), pdf = await convert(input, route);
  check(pdf, sample, width === 432 ? "nonbreaking" : undefined);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const hyphen = glyphs.find(g => g.unicode === "-")!;
  const line = glyphs.filter(g => g.baselineY === hyphen.baselineY);
  assert.equal(line.map(g => g.unicode).join(""), width === 80 ? "Alpha-Beta" : "Keep Alpha-Beta");
  if (width === 80) {
    // Independent 12pt hmtx widths of Alpha: Arial 30.685546875,
    // Times 29.33203125; Courier's standard advance is 36pt. The new
    // line rounds Alpha alone, without carrying the previous Keep portion.
    const prefix = sample.family === "Arial" ? 30.7 : sample.family === "Times New Roman" ? 29.35 : 36;
    const dash = sample.family === "Courier New" ? 7.2 : 4;
    assert.ok(Math.abs(hyphen.matrix[4] - line[0]!.matrix[4] - prefix) < 0.0001);
    assert.ok(Math.abs(line[6]!.matrix[4] - hyphen.matrix[4] - dash) < 0.0001);
  }
  const entries = readZipArchiveEntries(input);
  const stories = parseDocxStories(parseXml(decode(entries.get("word/document.xml"))), entries, 612, 792);
  const retained = stories[0]![sample.story as "header" | "footer"].filter(p => "text" in p).map(p => p.text).join("");
  assert.equal(retained, "Keep Alpha‑Beta\n");
  docxStoryLayout(612, 792, stories[0]);
  assert.equal(stories[0]![sample.story as "header" | "footer"].filter(p => "text" in p).map(p => p.text).join(""), retained);
});
for (const story of ["header", "footer"]) for (const failure of ["cancel", "limit", "storage"])
it(`preserves ${story} output and cleans storage on ${failure}`, async t => {
  const sample = reference.find(r => r.story === story)!;
  const input = fixture(sample), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = encode("previous PDF"), write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "limit" ? {maxOutputBytes: 1000} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const sample of reference) for (const kind of ["literal", "element", "ascii"])
it(`fits ${sample.story} ${sample.family} ${kind} using the painted advance`, () => {
  // Tight twip-aligned frames: ASCII fits, the fallback U+2011 advance does not.
  const width = sample.family === "Arial" ? 90.75 : sample.family === "Times New Roman" ? 83.65 : 108.01;
  const entries = readZipArchiveEntries(fixture(sample, kind, width));
  const stories = parseDocxStories(parseXml(decode(entries.get("word/document.xml"))), entries, 612, 792);
  const story = stories[0]!;
  for (const bodyFontMetrics of [false, true]) {
    story.bodyFontMetrics = bodyFontMetrics;
    story.margins.right = 522 - width;
    const lines = docxStoryLayout(612, 792, story)[sample.story as "header" | "footer"];
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.runs.filter(r => "text" in r).map(r => r.text).join(""), "Keep Alpha-Beta");
  }
});
for (const story of ["header", "footer"])
it(`decodes split UTF-8 ${story} hyphens in bounded storage`, async t => {
  const sample = reference.find(r => r.story === story)!;
  const retain = OfficeXml.prototype.retain, read = PagedStorage.prototype.read, close = PagedStorage.prototype.close;
  const opened = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
  let split = false;
  t.mock.method(OfficeXml.prototype, "retain", async function(this: OfficeXml, ...args: Parameters<typeof retain>) {
    const xml = this.xml;
    Object.defineProperty(this, "xml", {value: {...xml, async *value(...args: Parameters<typeof xml.value>) {
      for await (const bytes of xml.value(...args)) {
        if (bytes.includes(0xe2)) {split = true; for (const byte of bytes) yield Uint8Array.of(byte);}
        else yield bytes;
      }
    }}});
    return retain.call(this, ...args);
  });
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    opened.add(this); assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) {closed.add(this); return close.call(this);});
  check(await convert(fixture(sample, "literal", 80, true), "file"), sample);
  assert.ok(split);
  assert.ok(opened.size);
  for (const storage of opened) assert.ok(closed.has(storage));
});
