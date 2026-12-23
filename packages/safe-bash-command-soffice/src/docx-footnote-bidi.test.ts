import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {DocxStoryLines} from "./docx-stories.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

import recorded from "./fixtures/docx-footnote-bidi/wasm.json" with {type: "json"};

const fixture = (kind: string, script: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-footnote-bidi/script-context-reduced-${kind}-${script}.docx`, import.meta.url)));
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded from supplied LibreOffice WASM 24.8.8.0 PDFs, converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Compare visual order and
// normalized glyph outlines, independent of PDF subset glyph IDs/content order.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of recorded.filter(sample => route === "command" || route === "sync" || sample.script === "mixed"))
it(`matches WASM ${sample.script} footnote shapes and placement (${route})`, async () => {
  const pdf = await convert(fixture("footnote", sample.script), route);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList(), glyphs = display.glyphs;
  const separator = display.paths[0]!.segments[0]!;
  assert.equal(separator.kind, "rect");
  if (separator.kind === "rect") {
    assert.equal(separator.x, 90); assert.equal(separator.width, 144); assert.equal(separator.height, 0.5);
    const baseline = sample.glyphs[0]!.y;
    assert.ok(Math.abs(separator.y - baseline - 16.3) < 0.01, "separator follows the shaped line band");
  }
  assert.equal(glyphs.filter(g => g.baselineY > 200).map(g => g.unicode).join(""), "Before 1after.Second body paragraph.");
  const actual = glyphs.filter(g => g.baselineY < 200).sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
  const expected = [...sample.glyphs].sort((a, b) => b.y - a.y || a.x - b.x);
  assert.equal(actual.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
  assert.equal(actual.length, expected.length);
  for (const [i, glyph] of actual.entries()) {
    const reference = expected[i]!;
    assert.equal(glyph.fontSize, reference.size);
    assert.equal(glyph.fontName, reference.font);
    assert.ok(Math.abs(glyph.matrix[4] - reference.x) < 0.4, `${glyph.unicode} x ${glyph.matrix[4]} expected ${reference.x}`);
    assert.ok(Math.abs(glyph.baselineY - reference.y) < 0.08, `${glyph.unicode} baseline ${glyph.baselineY} expected ${reference.y}`);
    if (!reference.outline) continue;
    assert.equal(glyph.outline?.segments.length, reference.outline.length);
    for (const [j, segment] of glyph.outline!.segments.entries()) {
      const referenceSegment: (typeof reference.outline)[number] = reference.outline[j]!;
      assert.equal(segment.kind, referenceSegment.kind);
      for (const [key, value] of Object.entries(segment)) if (typeof value === "number") {
        const normalized = (value - (key.startsWith("x") ? glyph.matrix[4] : glyph.baselineY)) / glyph.fontSize;
        assert.ok(Math.abs(normalized - Number(referenceSegment[key as keyof typeof referenceSegment])) < 0.0002, `${glyph.unicode} outline ${j} ${key}`);
      }
    }
  }
});
for (const script of ["latin", "hebrew", "arabic", "mixed"])
it(`preserves the ${script} endnote control`, async () => {
  const pdf = await convert(fixture("endnote", script), "sync");
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.ok(glyphs.every(g => !g.unicode.trim() || g.outline?.segments.length));
  assert.ok(glyphs.map(g => g.unicode).join("").endsWith("Second paragraph"));
});

const encode = (text: string) => new TextEncoder().encode(text);
function wrappedNotes(repetitions = 12) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p>${run("Body")}<w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p><w:sectPr><w:pgSz w:w="4800" w:h="15840"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>',
    "word/footnotes.xml": `<w:footnotes xmlns:w="${w}">${[1, 2].map(id => `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/></w:r>${Array.from({length: repetitions}, () => run("ABC אבג سلام DEF ")).join("")}${run("END")}</w:p></w:footnote>`).join("")}</w:footnotes>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
for (const route of ["command", "sync"] as const)
it(`wraps multiple mixed-script notes with their own labels (${route})`, async () => {
  const pdf = await convert(wrappedNotes(), route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.filter(g => g.unicode === "1" || g.unicode === "2").map(g => g.unicode), ["1", "2", "1", "2"]);
  assert.equal(glyphs.filter(g => g.unicode === "א").length, 24);
  assert.equal(glyphs.filter(g => g.unicode === "لا").length, 24);
  const lines = new Set(glyphs.filter(g => g.unicode === "א").map(g => g.baselineY));
  assert.ok(lines.size >= 12);
  assert.ok(glyphs.every(g => g.matrix[4] >= 54 && g.bbox[2] <= 186.1));
  const labels = glyphs.filter(g => g.unicode === "1" || g.unicode === "2");
  assert.ok(labels[2]!.baselineY > labels[3]!.baselineY && labels[3]!.baselineY > 54);
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "storage", "cancel publication", "page fit"] as const)
it(`preserves SafeFS authority and atomic shaped-note output: ${failure} (${route})`, async t => {
  const input = wrappedNotes(failure === "page fit" ? 150 : 12), original = input.slice();
  const fs = createMemoryFuseFileSystem(), previous = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `bounded write: ${bytes.length}`);
    if (++writes === 8 && failure === "storage") throw stopped;
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, cwd: "/", signal: controller.signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0, diagnostic);
      assert.ok(reads && writes && published);
    } else {
      if (failure === "storage" || failure === "page fit") {
        assert.equal((await operation()).exitCode, 1);
        assert.ok(diagnostic.includes(failure === "storage" ? "storage" : "fit"), diagnostic);
      } else await assert.rejects(operation, failure === "cancel publication" ? (error: unknown) => error === stopped : /byte limit exceeded/i);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("bounds shaped paragraph collection and honors cancellation before shaping", () => {
  const lines = new DocxStoryLines(200, 700);
  assert.throws(() => lines.addParagraphText("א".repeat(65537)), /working limit/);
  lines.addParagraphText("שלום");
  assert.throws(() => lines.endParagraph(AbortSignal.abort()), {name: "AbortError"});
});
for (const route of ["sync", "async"] as const)
it(`retains source and previous output when shaped notes cannot fit (${route})`, async () => {
  const input = wrappedNotes(150), previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("fit"), result.stderr);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", previous]]));
});

it("keeps Arabic shaping across chunks of the same retained run", () => {
  const complete = new DocxStoryLines(200, 700), chunked = new DocxStoryLines(200, 700), style = {size: 11};
  complete.addParagraphText("سلام", style);
  chunked.addParagraphText("س", style); chunked.addParagraphText("ل", style); chunked.addParagraphText("ام", style);
  complete.endParagraph(new AbortController().signal); chunked.endParagraph(new AbortController().signal);
  assert.deepEqual(chunked.lines, complete.lines);
});
