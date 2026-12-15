import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

function fixture(family: string, start: number, end = start, marked = true, split = false, paragraph = "", prefix = "") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const font = `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="22"/>`;
  const run = (text: string) => text ? `<w:r><w:rPr>${font}</w:rPr><w:t>${text}</w:t></w:r>` : "";
  const text = "tttttttt", parts: string[] = [];
  for (let index = 0; index <= text.length; index++) {
    if (marked && index === start) parts.push('<w:bookmarkStart w:id="9" w:name="NoteSpan"/>');
    if (marked && index === end) parts.push('<w:bookmarkEnd w:id="9"/>');
    if (index < text.length) parts.push(run(text[index]!));
  }
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t><w:endnoteReference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1800" w:right="1800" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${font}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>',
    "word/endnotes.xml": `<w:endnotes ${ns}><w:endnote w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:endnoteRef/></w:r>${prefix}${marked || split ? parts.join("") : run(text)}</w:p></w:endnote></w:endnotes>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        stdin: toByteSource(""), signal: new AbortController().signal, ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Recorded Matbee LibreOffice WASM 2.7.2: eight t glyphs at 11pt.
// Compare relative positions only; the whole-note and generated-label origins
// are separate. Courier and bookmarks at either edge leave paint unchanged.
for (const route of ["sync", "command"] as const)
for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const [start, end] of [[4, 4], [4, 8], ...(family === "Times New Roman" ? [] : [[0, 0], [3, 3], [8, 8]])])
it(`ends endnote portions at ${family} bookmark ${start}:${end} (${route})`, async () => {
  const glyphs = await convert(fixture(family, start!, end!), route);
  const plain = await convert(fixture(family, 0, 0, false), route);
  assert.deepEqual(glyphs.slice(0, 7), plain.slice(0, 7), "body, label and first note glyph are unchanged");
  const note = glyphs.slice(6);
  assert.equal(note.map(glyph => glyph.unicode).join(""), "tttttttt");
  const width = family === "Courier New" ? 6.6 : 3.047;
  const correction = family === "Courier New" ? 0 : start === 3 ? 0.009 : start === 4 ? 0.012 : 0;
  for (const [index, glyph] of note.entries()) {
    const expected = index * width + (index >= start! ? correction : 0);
    assert.ok(Math.abs(glyph.matrix[4] - note[0]!.matrix[4] - expected) < 0.0001, `glyph ${index}: expected ${expected}, got ${glyph.matrix[4] - note[0]!.matrix[4]}`);
    assert.equal(glyph.fontName, plain[index + 6]!.fontName);
    assert.equal(glyph.fontSize, 11);
    assert.equal(glyph.baselineY, plain[index + 6]!.baselineY);
    assert.deepEqual(glyph.color, plain[index + 6]!.color);
  }
});

for (const route of ["sync", "async", "file", "command"] as const)
it(`keeps equivalent endnote runs joined without a bookmark (${route})`, async () => {
  const plain = await convert(fixture("Arial", 0, 0, false), route);
  assert.deepEqual(await convert(fixture("Arial", 0, 0, false, true), route), plain);
  const marked = (await convert(fixture("Arial", 4), route)).slice(6);
  assert.ok(Math.abs(marked[4]!.matrix[4] - marked[0]!.matrix[4] - 12.2) < 0.0001);
});

for (const route of ["sync", "command"] as const)
it(`ends an endnote portion at an interior range endpoint (${route})`, async () => {
  const note = (await convert(fixture("Arial", 0, 4), route)).slice(6);
  assert.ok(Math.abs(note[4]!.matrix[4] - note[0]!.matrix[4] - 12.2) < 0.0001);
});

for (const alignment of ["left", "center", "right", "both"])
for (const prefix of ["", '<w:r><w:tab/></w:r>', '<w:r><w:rPr><w:b/></w:rPr><w:t>prefix prefix prefix </w:t></w:r>'])
it(`keeps a endnote bookmark through ${alignment} alignment and ${prefix ? "tab/wrap" : "plain"} layout`, async () => {
  const glyphs = await convert(fixture("Arial", 4, 4, true, false, `<w:jc w:val="${alignment}"/><w:ind w:right="6500"/>`, prefix), "command");
  const note = glyphs.slice(-8);
  assert.equal(note.map(glyph => glyph.unicode).join(""), "tttttttt");
  assert.ok(Math.abs(note[4]!.matrix[4] - note[0]!.matrix[4] - 12.2) < 0.0001);
  assert.equal(note[4]!.baselineY, note[0]!.baselineY);
});

for (const failure of ["output limit", "cancellation"] as const)
it(`keeps bookmarked endnote output atomic on ${failure}`, async () => {
  const input = fixture("Arial", 4), fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3);
  const controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      stdin: toByteSource(""), signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "command"] as const)
it(`ends endnote portions at both interior range endpoints (${route})`, async () => {
  const note = (await convert(fixture("Arial", 3, 6), route)).slice(6);
  for (const [index, glyph] of note.entries()) {
    const expected = index * 3.047 + (index >= 3 ? 0.009 : 0) + (index >= 6 ? 0.009 : 0);
    assert.ok(Math.abs(glyph.matrix[4] - note[0]!.matrix[4] - expected) < 0.0001);
  }
});

for (const route of ["sync", "command"] as const)
it(`keeps endnote bookmark offsets local to each paragraph (${route})`, async () => {
  const entries = readZipArchiveEntries(fixture("Arial", 4));
  const xml = new TextDecoder().decode(entries.get("word/endnotes.xml"));
  entries.set("word/endnotes.xml", new TextEncoder().encode(xml.replace("</w:endnote>", '<w:p><w:r><w:t>éΩ</w:t></w:r></w:p><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr><w:t>tttt</w:t></w:r><w:bookmarkStart w:id="10" w:name="Later"/><w:bookmarkEnd w:id="10"/><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr><w:t>tttt</w:t></w:r></w:p></w:endnote>')));
  const note = (await convert(createStoredZipArchive(Object.fromEntries(entries)), route)).slice(-8);
  assert.equal(note.map(glyph => glyph.unicode).join(""), "tttttttt");
  assert.ok(Math.abs(note[4]!.matrix[4] - note[0]!.matrix[4] - 12.2) < 0.0001);
});
