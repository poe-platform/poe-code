import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeCli, runSofficeFileCli} from "./index.js";
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function source(kind: string, encoding: string, pages = 3, literal = false) {
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-page-fields/${kind}-${encoding}.docx`, import.meta.url))));
  const name = `word/${kind}s.xml`;
  let note = decode(parts.get(name)).replaceAll("PAGE", "NUMPAGES");
  if (literal) {
    const control = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-page-fields/${kind}-simple.docx`, import.meta.url))));
    note = decode(control.get(name)).replace('<w:fldSimple w:instr=" PAGE ">', "").replace("</w:fldSimple>", "").replace(">99</w:t>", `>${pages}</w:t>`);
  }
  parts.set(name, encode(note.replace("Note after", "Note after Literal 99")));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace(" Body after</w:t></w:r>", ' Body after </w:t></w:r><w:fldSimple w:instr="PAGE"><w:r><w:t>99</w:t></w:r></w:fldSimple><w:r><w:t>/</w:t></w:r><w:fldSimple w:instr="NUMPAGES"><w:r><w:t>99</w:t></w:r></w:fldSimple>')));
  if (pages > 3) parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace("<w:body>", '<w:body>' + '<w:p><w:r><w:t>Inserted page</w:t><w:br w:type="page"/></w:r></w:p>'.repeat(pages - 3))));
  return createStoredZipArchive(Object.fromEntries(parts));
}
const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command" | "alias") {
  const saved = input.slice(), files = new Map([["/source.docx", input]]);
  if (route === "sync" || route === "async") {
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/source.docx"), saved);
    return PdfDocument.load(files.get("/source.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await (route === "alias" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: route === "alias" ? "libreoffice" : "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), saved);
    return PdfDocument.load(await readFuseFile(fs, "/source.pdf"));
  } finally {await fs.destroy();}
}
// LibreOffice WASM 2.7.2: both note kinds display 3, then 4 after inserting
// a first page. Each source field deliberately caches the stale result 99.
for (const route of ["sync", "command"] as const) for (const kind of ["footnote", "endnote"]) for (const encoding of ["simple", "complex"]) for (const pages of [3, 4]) {
  it(`evaluates ${encoding} NUMPAGES in ${kind} with ${pages} pages (${route})`, async () => {
    const pdf = await convert(source(kind, encoding, pages), route);
    assert.equal(pdf.pageCount, pages);
    const notePage = kind === "footnote" ? pages - 2 : pages - 1, text = pdf.getPage(notePage).extractText();
    assert.ok(text.includes(`1 Note before ${pages} Note after Literal 99`), text);
    assert.ok(pdf.getPage(pages - 2).extractText().includes(`Body after ${pages - 1}/${pages}`));
    const glyphs = pdf.getPage(notePage).evaluateDisplayList().glyphs;
    const noteStart = glyphs.map(glyph => glyph.unicode).join("").indexOf("Note before");
    assert.ok(noteStart >= 0);
    for (const glyph of glyphs.slice(noteStart, noteStart + 11)) {
      assert.equal(glyph.fontSize, 10);
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    }
    const control = await convert(source(kind, encoding, pages, true), route);
    for (let page = 0; page < pages; page++) assert.equal(pdf.getPage(page).extractText(), control.getPage(page).extractText());
  });
}
for (const route of ["async", "file", "alias"] as const) it(`evaluates note NUMPAGES through ${route}`, async () => {
  const pdf = await convert(source("footnote", "complex", 4), route);
  assert.equal(pdf.pageCount, 4);
  assert.ok(pdf.getPage(2).extractText().includes("Note before 4 Note after Literal 99"));
});

for (const mode of ["malformed", "storage", "output limit", "cancel publication"] as const) it(`keeps note NUMPAGES PDF output atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const parts = readZipArchiveEntries(source("footnote", "simple"));
  if (mode === "malformed") parts.set("word/footnotes.xml", encode(decode(parts.get("word/footnotes.xml")!).replace('w:instr=" NUMPAGES "', 'w:instr="DATE"')));
  const input = createStoredZipArchive(Object.fromEntries(parts)), saved = encode("previous PDF");
  let diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("%PDF-")) {reached = true; if (mode === "storage") throw failure;}
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.pdf", saved);
    const pending = createSofficeCommand({limits: mode === "output limit" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/source.docx"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (mode === "malformed" || mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode === "malformed" ? "Unsupported DOCX footnote field" : "conversion failed: storage"), diagnostic);}
    else await assert.rejects(async () => pending, error => mode === "cancel publication" ? error === failure : error instanceof RangeError);
    if (mode !== "malformed") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});

for (const route of ["sync", "command"] as const) it(`remeasures a two-digit note page total (${route})`, async () => {
  const pdf = await convert(source("footnote", "complex", 10), route);
  assert.equal(pdf.pageCount, 10);
  assert.ok(pdf.getPage(8).extractText().includes("Note before 10 Note after Literal 99"));
});
for (const route of ["sync", "command"] as const) for (const kind of ["footnote", "endnote"]) it(`preserves formatted note NUMPAGES (${kind}, ${route})`, async () => {
  const parts = readZipArchiveEntries(source(kind, "simple")), name = `word/${kind}s.xml`;
  parts.set(name, encode(decode(parts.get(name)).replace(' NUMPAGES ', ' NUMPAGES \\* ROMAN ').replace('<w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">99', '<w:sz w:val="28"/><w:b/><w:i/><w:color w:val="123456"/></w:rPr><w:t xml:space="preserve">99')));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(parts)), route);
  const page = pdf.getPage(kind === "footnote" ? 1 : 2);
  assert.ok(page.extractText().includes("Note before III Note after Literal 99"));
  const glyphs = page.evaluateDisplayList().glyphs, index = glyphs.map(glyph => glyph.unicode).join("").indexOf("III");
  assert.ok(index >= 0);
  for (const glyph of glyphs.slice(index, index + 3)) {
    assert.equal(glyph.fontSize, 14);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans-BoldItalic");
  }
});
