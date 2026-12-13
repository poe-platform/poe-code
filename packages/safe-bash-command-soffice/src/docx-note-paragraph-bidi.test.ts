import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {docxBidiText} from "./docx-bidi.js";
import {DocxStoryLines} from "./docx-stories.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-note-paragraph-bidi/wasm.json" with {type: "json"};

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
  } finally {await fs.destroy();}
}

// Supplied LibreOffice WASM 24.8.8.0 PDFs, converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Records exclude the two body lines.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of recorded)
if (route === "command" || route === "sync" || (route === "file"
  ? ["note-active-ctl-next-footnote-arabic-bidi-on", "note-active-ctl-next-endnote-hebrew-bidi-off", "script-context-reduced-endnote-arabic"]
  : ["note-active-ctl-next-endnote-arabic-bidi-on", "note-active-ctl-next-footnote-hebrew-bidi-off", "script-context-reduced-footnote-hebrew"]).includes(sample.name))
it(`matches WASM note paragraph direction: ${sample.name} (${route})`, async () => {
  const directory = sample.name.startsWith("script-context") ? "docx-footnote-bidi" : "docx-note-paragraph-bidi";
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${directory}/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.slice(0, 36).map(g => g.unicode).join(""), `Before ${sample.name.includes("endnote") ? "i" : "1"}after.Second body paragraph.`);
  const actual = display.glyphs.slice(36).sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
  const expected = [...sample.glyphs].sort((a, b) => b.y - a.y || a.x - b.x);
  assert.equal(actual.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
  for (const [index, glyph] of actual.entries()) {
    const reference = expected[index]!;
    assert.equal(glyph.fontSize, reference.size);
    assert.equal(glyph.fontName?.split("+").at(-1), reference.font);
    assert.ok(Math.abs(glyph.matrix[4] - reference.x) < 0.4, `${glyph.unicode} x ${glyph.matrix[4]} expected ${reference.x}`);
    assert.ok(Math.abs(glyph.baselineY - reference.y) < (sample.name.includes("endnote") ? 0.25 : 0.12), `${glyph.unicode} y ${glyph.baselineY} expected ${reference.y}`);
    assert.ok(!glyph.unicode.trim() || glyph.outline?.segments.length);
  }
});

function switchingNote(kind: "footnote" | "endnote", inherited: boolean, repetitions = 4) {
  const p = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const child = '<w:pStyle w:val="Child"/>';
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="6000" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind} w:id="1">${p("Before אבג سلام After ".repeat(repetitions) + "END", inherited ? child : '<w:bidi/>')}${p("Reset אבג سلام After ".repeat(repetitions) + "END", (inherited ? child : "") + '<w:bidi w:val="0"/>')}${p("Following.")}${p("Latin tail", '<w:bidi w:val="1"/>')}</w:${kind}></w:${kind}s>`,
    "word/styles.xml": '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:bidi/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>'
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

for (const route of ["command", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
it(`wraps inherited RTL, direct LTR reset, omitted and Latin RTL paragraphs independently (${kind}, ${route})`, async () => {
  const inherited = await convert(switchingNote(kind, true), route);
  const direct = await convert(switchingNote(kind, false), route);
  const display = inherited.getPage(0).evaluateDisplayList();
  assert.deepEqual(display, direct.getPage(0).evaluateDisplayList(), "inherited direction matches direct paragraph properties");
  assert.equal(inherited.pageCount, 1);
  const notes = display.glyphs.slice(5);
  const reset = notes.findIndex(g => g.unicode === "R"), following = notes.findIndex(g => g.unicode === "F");
  assert.ok(reset > 0 && following > reset);
  const rtl = notes.slice(0, reset), ltr = notes.slice(reset, following);
  for (const [paragraph, direction] of [[rtl, "rtl"], [ltr, "ltr"]] as const) {
    const baselines = [...new Set(paragraph.map(g => g.baselineY))];
    assert.ok(baselines.length > 1, "the note paragraph wraps");
    for (const y of baselines) {
      const line = paragraph.filter(g => g.baselineY === y);
      const left = Math.min(...line.map(g => g.matrix[4]));
      const right = Math.max(...line.map(g => g.matrix[4] + g.advanceWidth));
      assert.ok(left >= 71.9 && right <= 228.1, `${direction} remains inside the print area`);
      assert.ok(Math.abs(direction === "rtl" ? right - 228 : left - 72) < 0.2, `${direction} uses its paragraph edge`);
    }
  }
  const marker = rtl[0]!;
  assert.equal(marker.unicode, kind === "footnote" ? "1" : "i");
  assert.ok(Math.abs(marker.matrix[4] + marker.advanceWidth - 228) < 0.2, "automatic label owns the right edge");
  assert.ok(Math.abs(notes[following]!.matrix[4] - 72) < 0.1, "omitted direction returns to LTR");
  const last = notes.at(-1)!;
  assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - 228) < 0.2, "Latin-only RTL paragraph uses the right edge");
  if (kind === "footnote") {
    const separator = display.paths[0]!.segments[0]!;
    assert.equal(separator.kind, "rect");
    if (separator.kind === "rect") {
      assert.equal(separator.x, 72); assert.equal(separator.width, 144);
      assert.ok(separator.y > Math.max(...notes.map(g => g.baselineY)), "reservation puts the separator above all note lines");
      assert.ok(separator.y < display.glyphs[0]!.baselineY, "body remains above the note area");
    }
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "output limit", "cancel publication"] as const)
it(`keeps RTL note storage bounded and publication atomic: ${failure} (${route})`, async t => {
  const input = switchingNote("footnote", true), original = input.slice(), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), stopped = new Error("cancelled");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0, stderr = "";
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384); reads++;
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); writes++;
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
    const args = ["--convert-to", "pdf", "/input.docx"], limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, cwd: "/", signal: controller.signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0, stderr);
      assert.ok(reads && writes && published);
    } else {
      await assert.rejects(operation, failure === "cancel publication" ? (error: unknown) => error === stopped : /byte limit exceeded/i);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("bounds RTL paragraph collection and checks cancellation before shaping", () => {
  const lines = new DocxStoryLines(200, 700);
  lines.direction = "rtl";
  assert.throws(() => lines.addParagraphText("א".repeat(65537)), /working limit/);
  lines.addParagraphText("Before שלום After");
  assert.throws(() => lines.endParagraph(AbortSignal.abort()), {name: "AbortError"});
});

for (const route of ["async", "sync"] as const)
it(`leaves source and prior output intact when RTL footnotes exceed the page (${route})`, async () => {
  const input = switchingNote("footnote", true, 200), original = input.slice(), previous = new TextEncoder().encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("fit"), result.stderr);
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
});

it("keeps a multi-digit automatic label LTR at the RTL paragraph edge without changing logical text", () => {
  const text = "12Before אבג After", length = new TextEncoder().encode(text).length;
  const styles = [{start: 0, length: 2, bold: false, italic: false, noteLabel: true}, {start: 2, length: length - 2, bold: false, italic: false}];
  const original = structuredClone(styles);
  const line = docxBidiText(text, styles, false, new AbortController().signal, "rtl")!.line(0, length);
  assert.equal(line.text, text);
  assert.equal(line.glyphs.map(g => g.unicode).join(""), text);
  assert.deepEqual(styles, original);
  const one = line.glyphs[0]!, two = line.glyphs[1]!, before = line.glyphs[2]!;
  assert.ok(one.x < two.x && one.x > before.x);
});
