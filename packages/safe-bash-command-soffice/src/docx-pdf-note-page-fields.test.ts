import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const encode = (text: string) => new TextEncoder().encode(text);
const source = (kind: string, encoding = "complex") => new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-page-fields/${kind}-${encoding}.docx`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "file" | "async" = "command") {
  const fs = createMemoryFuseFileSystem(), saved = input.slice(), files = new Map([["/source.docx", input]]);
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, saved);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), saved);
    return PdfDocument.load(route === "async" ? files.get("/source.pdf")! : await readFuseFile(fs, "/source.pdf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOfficeDev 24.8.8.0.0 WASM: both references are on page 2,
// but the footnote field is 2 and the document-end endnote field is 3.
for (const kind of ["footnote", "endnote"]) for (const encoding of ["simple", "complex"]) {
  it(`evaluates ${encoding} PAGE on the ${kind}'s final page`, async () => {
    const pdf = await convert(source(kind, encoding));
    assert.equal(pdf.pageCount, 3);
    const pages = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""));
    const page = kind === "footnote" ? 2 : 3;
    assert.ok(pages[1]!.includes("Body before 1 Body after"), pages[1]);
    assert.ok(pages[page - 1]!.includes(`1 Note before ${page} Note after`), pages[page - 1]);
    assert.ok(pages.every(text => !text.includes("99")), pages.join("\n"));
  });
}

for (const route of ["file", "async"] as const) it(`evaluates note PAGE through the ${route} API`, async () => {
  const pdf = await convert(source("footnote"), route);
  assert.equal(pdf.pageCount, 3);
  assert.ok(pdf.getPage(1).extractText().includes("Note before 2 Note after"));
});

for (const kind of ["footnote", "endnote"]) it(`updates ${kind} PAGE after inserting a body page, preserving body fields`, async () => {
  const parts = readZipArchiveEntries(source(kind));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")!)
    .replace("<w:body>", '<w:body><w:p><w:r><w:t>Inserted page</w:t><w:br w:type="page"/></w:r></w:p>')
    .replace(' Body after</w:t></w:r>', ' Body after</w:t></w:r><w:r><w:t xml:space="preserve"> PAGE=</w:t></w:r><w:fldSimple w:instr="PAGE"><w:r><w:t>99</w:t></w:r></w:fldSimple><w:r><w:t xml:space="preserve"> NUMPAGES=</w:t></w:r><w:fldSimple w:instr="NUMPAGES"><w:r><w:t>99</w:t></w:r></w:fldSimple>')));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  assert.equal(pdf.pageCount, 4);
  assert.ok(pdf.getPage(2).extractText().includes("PAGE=3 NUMPAGES=4"));
  assert.ok(pdf.getPage(kind === "footnote" ? 2 : 3).extractText().includes(`Note before ${kind === "footnote" ? 3 : 4} Note after`));
});

for (const kind of ["footnote", "endnote"]) for (const encoding of ["simple", "complex"]) it(`keeps ${kind} ${encoding} PAGE formatting and static digits`, async () => {
  const parts = readZipArchiveEntries(source(kind, encoding));
  const properties = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="28"/><w:b/><w:i/><w:color w:val="123456"/></w:rPr>';
  const run = `<w:r>${properties}<w:t>99</w:t></w:r>`;
  const field = encoding === "simple" ? `<w:fldSimple w:instr="PAGE \\* ROMAN">${run}</w:fldSimple>`
    : `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE \\* ROMAN</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  parts.set(`word/${kind}s.xml`, encode(`<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/><w:t xml:space="preserve">Before </w:t></w:r>${field}<w:r><w:t xml:space="preserve"> After Literal 99</w:t></w:r></w:p></w:${kind}></w:${kind}s>`));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  assert.equal(pdf.pageCount, 3);
  const glyphs = pdf.getPage(kind === "footnote" ? 1 : 2).evaluateDisplayList().glyphs;
  const text = glyphs.map(glyph => glyph.unicode).join("");
  assert.ok(text.includes(`1Before ${kind === "footnote" ? "II" : "III"} After Literal 99`), text);
  const digits = glyphs.filter(glyph => glyph.unicode === "I");
  assert.equal(digits.length, kind === "footnote" ? 2 : 3);
  for (const digit of digits) {
    assert.equal(digit.fontSize, 14);
    assert.equal(digit.fontName, "LiberationSans-BoldItalic");
    assert.deepEqual(digit.color, {r: 18 / 255, g: 52 / 255, b: 86 / 255});
  }
});

it("remeasures footnote fields using section numbering and matches a literal layout", async () => {
  const parts = readZipArchiveEntries(source("footnote", "simple"));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")!).replace("</w:sectPr>", '<w:pgNumType w:start="88" w:fmt="upperRoman"/></w:sectPr>')));
  const note = decode(parts.get("word/footnotes.xml")!).replace(" Note before ", " Note before ".repeat(5));
  parts.set("word/footnotes.xml", encode(note));
  const evaluated = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  parts.set("word/footnotes.xml", encode(note.replace('<w:fldSimple w:instr=" PAGE ">', "").replace("</w:fldSimple>", "").replace(">99</w:t>", ">LXXXIX</w:t>")));
  const literal = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  assert.equal(evaluated.pageCount, 3);
  assert.equal(literal.pageCount, evaluated.pageCount);
  for (let page = 0; page < evaluated.pageCount; page++) assert.deepEqual(evaluated.getPage(page).evaluateDisplayList(), literal.getPage(page).evaluateDisplayList());
});

for (const kind of ["footnote", "endnote"]) it(`keeps literal 99 in a plain ${kind}`, async () => {
  const parts = readZipArchiveEntries(source(kind, "simple"));
  parts.set(`word/${kind}s.xml`, encode(decode(parts.get(`word/${kind}s.xml`)!).replace('<w:fldSimple w:instr=" PAGE ">', "").replace("</w:fldSimple>", "").replace(">99</w:t>", ">Literal 99</w:t>")));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  assert.equal(pdf.pageCount, 3);
  assert.ok(pdf.getPage(kind === "footnote" ? 1 : 2).extractText().includes("Note before Literal 99 Note after"));
});

for (const mode of ["malformed", "storage", "output limit", "cancel publication"] as const) it(`keeps note PAGE PDF output atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const parts = readZipArchiveEntries(source("footnote", "simple"));
  if (mode === "malformed") parts.set("word/footnotes.xml", encode(decode(parts.get("word/footnotes.xml")!).replace('w:instr=" PAGE "', 'w:instr="NUMPAGES"')));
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

it("rejects note fields atomically in the legacy synchronous converter", () => {
  const input = source("footnote"), previous = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX footnote content: fldChar"), result.stderr);
  assert.deepEqual(files.get("/source.pdf"), previous);
  assert.deepEqual(files.get("/source.docx"), input);
});
