import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-story-bookmark-ref/pdf-reference.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-bookmark-ref/${name}.docx`, import.meta.url)));

// Recorded Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Reuse the byte-verified editable ODT inputs.
for (const expected of reference) it(`resolves recorded story bookmark REF in PDF: ${expected.name}`, async () => {
  const input = fixture(expected.name), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    const output = await readFuseFile(fs, "/output/input.pdf"), display = PdfDocument.load(output), pdf = await PDFDocument.load(output);
    assert.equal(display.pageCount, 2);
    for (const [index, recorded] of expected.pages.entries()) {
      const page = display.getPage(index), {glyphs} = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), recorded.text);
      assert.ok(glyphs.every(glyph => glyph.fontName === "LiberationSans" && glyph.fontSize === 12));
      const lines = glyphs.filter((glyph, i) => i === 0 || glyph.matrix[5] !== glyphs[i - 1]!.matrix[5]);
      assert.equal(lines.length, recorded.origins.length);
      for (const [i, glyph] of lines.entries()) {
        assert.ok(Math.abs(glyph.matrix[4] - recorded.origins[i]![0]!) < 0.15);
        assert.ok(Math.abs(792 - glyph.matrix[5] - recorded.origins[i]![1]!) < 0.15);
      }
      const annotations = pdf.getPage(index).node.Annots()!;
      assert.equal(annotations.size(), recorded.links.length);
      const link = annotations.lookup(0, PDFDict), target = recorded.links[0]!;
      const action = link.lookup(PDFName.of("A"), PDFDict);
      assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
      const destination = action.lookup(PDFName.of("D"), PDFArray);
      assert.equal(destination.get(0).toString(), pdf.getPage(target.page).ref.toString());
      assert.equal(destination.get(1).toString(), "/XYZ");
      assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - target.to[0]!) < 0.15);
      assert.ok(Math.abs(792 - destination.lookup(3, PDFNumber).asNumber() - target.to[1]!) < 0.15);
      const rect = link.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(rect[i]! - target.rect[i]!) < 1);
      const linked = glyphs.filter(glyph => {
        const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
        return x > rect[0]! && x < rect[2]! && y > rect[1]! && y < rect[3]!;
      }).map(glyph => glyph.unicode).join("");
      assert.equal(linked, "Target phrase");
    }
    const files = new Map([["/input.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/input.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.equal(decode(files.get("/input.txt")!), "Body page 1.\nBefore target Target phrase after target.\n");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
  } finally {await fs.destroy();}
});

const encode = (text: string) => new TextEncoder().encode(text);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (text: string, style = "") => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
function field(instruction: string, complex: boolean, cache = run("Old reference", '<w:i/><w:color w:val="0000FF"/>')) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:i/><w:color w:val="0000FF"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function source(story: string, body: string, kind = "header") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr>${body}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgNumType w:start="7"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}>${story}</w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}

for (const complex of [false, true]) it(`resolves styled, escaped and empty story bookmark ranges before layout (${complex})`, async () => {
  const target = "A&é", value = "café & <target> ".repeat(12);
  const story = '<w:p>' + run("Before|") + field(`REF "${target}"`, complex) + run("|After|")
    + field("REF Empty", complex) + run("|") + field('SET Empty "Assigned"', complex) + field("REF Empty", complex) + '</w:p>';
  const body = run("Outside|") + `<w:bookmarkStart w:id="1" w:name="${escape(target)}"/>` + run(value.slice(0, 30), "<w:b/>")
    + run(value.slice(30)) + '<w:bookmarkEnd w:id="1"/>' + run("|Outside") + '<w:bookmarkStart w:id="2" w:name="Empty"/><w:bookmarkEnd w:id="2"/>';
  const input = source(story, body), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  for (let index = 0; index < 2; index++) {
    const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    assert.ok(text.replaceAll(" ", "").startsWith(("Before|" + value + "|After||Assigned").replaceAll(" ", "")), text);
    const resolved = glyphs.slice(7, text.indexOf("|After|"));
    assert.ok(resolved.every(glyph => glyph.fontName.includes("Italic") && glyph.color.b === 1));
    assert.ok(new Set(resolved.map(glyph => glyph.matrix[5])).size > 1);
  }
  assert.deepEqual(files.get("/input.docx"), input);
});

it("bounds resolved story text independently of a short cached result", async () => {
  const input = source('<w:p>' + field("REF Topic", true) + '</w:p>', '<w:bookmarkStart w:id="1" w:name="Topic"/>' + run("Wide ".repeat(15000)) + '<w:bookmarkEnd w:id="1"/>');
  const previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("does not fit on the page"), result.stderr);
  assert.deepEqual(files.get("/input.pdf"), previous);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const mode of ["storage failure", "cancel resolution", "cancel publication", "output limit"] as const)
it(`keeps story REF PDF atomic and releases scratch storage on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("footer-ref-complex-target-later"), previous = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const read = PagedStorage.prototype.read;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    const bytes = await read.call(this, position, size);
    if (decode(bytes) === "Target phrase") {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel resolution") controller.abort(failure);
    }
    return bytes;
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.pdf", previous);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("storage"), diagnostic);}
    else await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
