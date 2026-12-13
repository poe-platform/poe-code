import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "sync" | "async" | "file" | "command";
const encode = (text: string) => new TextEncoder().encode(text);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-endnote-none/${name}.docx`, import.meta.url)));
// Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2, source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Anchors cover every line and
// number-size transition, including the text immediately after body references.
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-endnote-none/wasm.json", import.meta.url), "utf8")) as {
  name: string; pages: {text: string; glyphs: [number, string, number, number, number][]}[];
}[];

async function convert(input: Uint8Array, route: Route, success = true) {
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    const diagnostic = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, success ? 0 : 1, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!success) {
      assert.ok(diagnostic.includes("settings: numFmt"), diagnostic);
      assert.deepEqual(output, previous); return;
    }
    return PdfDocument.load(output);
  } finally { await fs.destroy(); }
}

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of recorded) it(`matches unnumbered endnotes and decimal controls: ${sample.name} (${route})`, async () => {
  const pdf = (await convert(fixture(sample.name), route))!;
  assert.equal(pdf.pageCount, sample.pages.length);
  for (const [index, page] of sample.pages.entries()) {
    const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), page.text);
    for (const [offset, char, x, y, size] of page.glyphs) {
      const glyph = glyphs[offset]!;
      assert.equal(glyph.unicode, char);
      assert.equal(glyph.fontSize, size);
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.2, `${char} x: ${glyph.matrix[4]} versus ${x}`);
      assert.ok(Math.abs(glyph.baselineY - y) < 0.2, `${char} baseline: ${glyph.baselineY} versus ${y}`);
    }
  }
});

function document(kind: "footnote" | "endnote", sectionFormat?: string, settingsFormat?: string) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const properties = (format: string) => `<w:${kind}Pr><w:numFmt w:val="${format}"/></w:${kind}Pr>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${[8, 3].map(id => `<w:p><w:r><w:t>Body${id}</w:t><w:${kind}Reference w:id="${id}"/><w:t>after.</w:t></w:r></w:p>`).join("")}<w:sectPr>${sectionFormat ? properties(sectionFormat) : ""}</w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/settings.xml": `<w:settings xmlns:w="${w}">${settingsFormat ? properties(settingsFormat) : ""}</w:settings>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}">${[3, 8].map(id => `<w:${kind} w:id="${id}"><w:p><w:r><w:${kind}Ref/><w:t>Note${id}.</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>Last${id}.</w:t></w:r></w:p></w:${kind}>`).join("")}</w:${kind}s>`
  }).map(([name, xml]) => [name, encode(xml)])));
}

for (const route of ["sync", "command"] as const) {
  it(`keeps note association, repeated references, custom marks and empty paragraphs (${route})`, async () => {
    const entries = readZipArchiveEntries(document("endnote", "none"));
    const xml = new TextDecoder().decode(entries.get("word/document.xml"))
      .replace('<w:endnoteReference w:id="3"/>', '</w:r><w:r><w:endnoteReference w:id="3" w:customMarkFollows="1"/><w:t>†*</w:t></w:r><w:r>')
      .replace('<w:sectPr>', '<w:p><w:r><w:t>Again</w:t><w:endnoteReference w:id="8"/><w:t>after.</w:t></w:r></w:p><w:sectPr>');
    entries.set("word/document.xml", encode(xml));
    const pdf = (await convert(createStoredZipArchive(Object.fromEntries(entries)), route))!;
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, text = glyphs.map(g => g.unicode).join("");
    assert.equal(text, "Body8after.Body3†*after.Againafter.Note8.Last8.†*Note3.Last3.");
    const note = glyphs[text.indexOf("Note8.")]!, last = glyphs[text.indexOf("Last8.")]!;
    const notes = new TextDecoder().decode(entries.get("word/endnotes.xml"));
    entries.set("word/endnotes.xml", encode(notes.replaceAll("<w:p/>", "<w:p></w:p>")));
    const expanded = (await convert(createStoredZipArchive(Object.fromEntries(entries)), route))!;
    assert.deepEqual(expanded.getPage(0).evaluateDisplayList(), pdf.getPage(0).evaluateDisplayList());
    entries.set("word/endnotes.xml", encode(notes.replaceAll("<w:p/>", "")));
    const compact = (await convert(createStoredZipArchive(Object.fromEntries(entries)), route))!.getPage(0).evaluateDisplayList().glyphs;
    const compactGap = compact[text.indexOf("Note8.")]!.baselineY - compact[text.indexOf("Last8.")]!.baselineY;
    assert.ok(note.baselineY - last.baselineY > compactGap, "empty authored paragraph retains its line box");
  });
  it(`keeps document-only none from suppressing default endnote numbers (${route})`, async () => {
    const inherited = (await convert(document("endnote", undefined, "none"), route))!;
    const defaulted = (await convert(document("endnote"), route))!;
    assert.deepEqual(inherited.getPage(0).evaluateDisplayList(), defaulted.getPage(0).evaluateDisplayList());
  });
  for (const location of ["section", "settings"] as const)
  it(`keeps footnote none unsupported in ${location} (${route})`, async () => {
    await convert(document("footnote", location === "section" ? "none" : undefined, location === "settings" ? "none" : undefined), route, false);
  });
}

for (const route of ["file", "command"] as const)
for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`unnumbered endnotes retain bounded storage and atomic output: ${failure} (${route})`, async t => {
  const input = fixture("note-boundaries-next-endnote-none-1"), fs = createMemoryFuseFileSystem();
  const previous = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw stopped;
    return write.call(this, position, bytes);
  });
  const publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--convert-to", "pdf", "/input.docx"], limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0);
      assert.ok(reads > 0 && writes > 0 && published > 0);
      assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).extractText().includes("Before Note two After"));
    } else {
      if (failure === "storage") { assert.equal((await operation()).exitCode, 1); assert.equal(writes, 8); }
      else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
