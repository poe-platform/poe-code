import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-story-noteref/pdf-reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const run = (text: string, style = "") => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function field(complex: boolean, instruction = "NOTEREF NoteOne \\h", cache = run("77")) {
  return complex ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>' + instruction.slice(0, 4) + '</w:instrText></w:r><w:r><w:instrText>' + instruction.slice(4) + '</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
}
function source(kind: "footnote" | "endnote", story: "body" | "header" | "footer", content: string) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("Original note")}<w:bookmarkStart w:id="42" w:name="NoteOne"/><w:r><w:${kind}Reference w:id="1"/></w:r><w:bookmarkEnd w:id="42"/>${run(" follows.")}</w:p><w:p>${story === "body" ? content : ""}</w:p><w:p>${run("Final body paragraph.")}</w:p>${story === "body" ? "" : `<w:sectPr><w:${story}Reference w:type="default" r:id="story"/></w:sectPr>`}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="note" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/>${story === "body" ? "" : `<Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story}" Target="story.xml"/>`}</Relationships>`),
    ...(story === "body" ? {} : {"word/story.xml": encode(`<w:${story === "header" ? "hdr" : "ftr"} ${ns}><w:p>${content}</w:p></w:${story === "header" ? "hdr" : "ftr"}>`)}),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run(`${kind.toUpperCase()} MARKER`)}</w:p></w:${kind}></w:${kind}s>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), saved = input.slice();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// NOTEREF stays cached, independently of the real note's label and body.
for (const reference of references) it(`renders recorded NOTEREF in PDF (${reference.name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-noteref/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const pdf = await convert(input), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.deepEqual(page.extractText().split("\n").filter(Boolean).sort(), reference.text.split("\n").filter(Boolean).sort());
  const cache = glyphs.filter(glyph => glyph.unicode === "7");
  assert.equal(cache.length, 2);
  assert.ok(cache.every(glyph => Math.abs(page.height - glyph.matrix[5] - reference.storyOrigin[1]!) < 0.15));
  const story = glyphs.filter(glyph => Math.abs(page.height - glyph.matrix[5] - reference.storyOrigin[1]!) < 0.15);
  assert.equal(story.map(glyph => glyph.unicode).join(""), "See note 77 here.");
  assert.ok(Math.abs(story[0]!.matrix[4] - reference.storyOrigin[0]!) < 0.15);
});

for (const kind of ["footnote", "endnote"] as const) for (const story of ["body", "header", "footer"] as const)
for (const complex of [false, true]) it(`keeps matched and missing NOTEREF caches with live pagination (${kind}, ${story}, ${complex})`, async () => {
  const content = run("See note ") + field(complex) + run("/") + field(complex, "NOTEREF Missing \\h")
    + run(" here. ") + field(false, "PAGE", run("99")) + run("/") + field(true, "NUMPAGES", run("99"));
  const pdf = await convert(source(kind, story, content));
  assert.equal(pdf.pageCount, 1);
  const label = kind === "footnote" ? "1" : "i";
  assert.deepEqual(pdf.getPage(0).extractText().split("\n").filter(Boolean).sort(),
    [`Original note${label} follows.`, "Final body paragraph.", `${label}${kind.toUpperCase()} MARKER`, "See note 77/77 here. 1/1"].sort());
});

for (const complex of [false, true]) it(`preserves styled and empty NOTEREF caches (${complex})`, async () => {
  const content = field(complex, undefined, "") + run("Before ")
    + field(complex, "NOTEREF NoteOne \\h \\p \\f \\* MERGEFORMAT", run("7", "<w:b/>") + run("7", "<w:i/>"))
    + field(complex, undefined, run("Other")) + run(" After") + field(complex, undefined, "");
  const page = (await convert(source("footnote", "footer", content))).getPage(0);
  assert.ok(page.extractText().includes("Before 77Other After"));
  assert.deepEqual(page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode === "7").map(glyph => glyph.fontName), ["Carlito-Bold", "Carlito-Italic"]);
});

it("rejects malformed and oversized NOTEREF stories without replacing PDF output", async () => {
  for (const content of [field(false, "NOTEREFOTHER NoteOne"), field(true, "NOTEREF NoteOne".padEnd(257)),
    field(false, undefined, field(true)), '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>NOTEREF NoteOne</w:instrText></w:r>',
    field(true, undefined, run("x".repeat(20000)))]) {
    const input = source("footnote", "header", content), saved = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("header/footer"), result.stderr);
    assert.deepEqual(files.get("/input.docx"), input);
    assert.deepEqual(files.get("/input.pdf"), saved);
  }
});

for (const failure of ["output limit", "cancel publication"] as const) it(`keeps NOTEREF PDF atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = source("footnote", "header", field(true)), saved = encode("previous PDF"), scratch = new Set<unknown>();
  let publishing = false;
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {publishing = true; controller.abort(reason); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(failure === "output limit" ? {limits: {maxOutputBytes: 100}} : {}), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}}),
    error => failure === "output limit" ? error instanceof RangeError : error === reason);
    assert.equal(publishing, failure === "cancel publication");
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
