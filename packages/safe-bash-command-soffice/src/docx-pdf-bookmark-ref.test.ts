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
import reference from "./fixtures/docx-odt-bookmark-ref/pdf-reference.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
// Actual Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Reuse the byte-verified ODT inputs; PDF resolves REF while TXT retains its cache.
for (const expected of reference) it(`resolves the recorded body bookmark REF in PDF: ${expected.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-bookmark-ref/${expected.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    const output = await readFuseFile(fs, "/output/input.pdf");
    const display = PdfDocument.load(output), pdf = await PDFDocument.load(output);
    assert.equal(display.pageCount, expected.pages.length);
    for (const [index, recorded] of expected.pages.entries()) {
      const page = display.getPage(index), {glyphs} = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), recorded.text);
      assert.ok(glyphs.every(glyph => glyph.fontName === recorded.font && glyph.fontSize === recorded.fontSize));
      assert.ok(Math.abs(glyphs[0]!.matrix[4] - recorded.origin[0]!) < 0.15);
      assert.ok(Math.abs(792 - glyphs[0]!.matrix[5] - recorded.origin[1]!) < 0.15);
      const annotations = pdf.getPage(index).node.Annots();
      assert.equal(annotations?.size() ?? 0, recorded.links.length);
      for (const [j, link] of recorded.links.entries()) {
        const action = annotations!.lookup(j, PDFDict).lookup(PDFName.of("A"), PDFDict);
        assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
        const destination = action.lookup(PDFName.of("D"), PDFArray);
        assert.equal(destination.get(0).toString(), pdf.getPage(link.page).ref.toString());
        assert.equal(destination.get(1).toString(), "/XYZ");
        assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - link.to[0]!) < 0.15);
        assert.ok(Math.abs(792 - destination.lookup(3, PDFNumber).asNumber() - link.to[1]!) < 0.15);
      }
    }
    const files = new Map([["/input.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/input.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    const paragraphs = ["Reference: Old reference End.", "Before target Target phrase after target."];
    if (expected.name.endsWith("target-first")) paragraphs.reverse();
    assert.equal(decode(files.get("/input.txt")!), paragraphs.join("\n") + "\n");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
  } finally {await fs.destroy();}
});

const encode = (text: string) => new TextEncoder().encode(text);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
function field(target: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> REF </w:instrText></w:r><w:r><w:instrText>${escape(target)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="REF ${escape(target)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/><w:pgNumType w:start="9"/></w:sectPr></w:body></w:document>`)});
}

for (const complex of [false, true]) it(`lays out split, empty and escaped bookmark ranges before and after REF (${complex})`, async () => {
  const target = 'A&é', value = 'café & <target> '.repeat(12), italic = '<w:i/><w:color w:val="0000FF"/>';
  const references = run("Before ") + field(`"${target}"`, run("Old", italic) + run(" cache"), complex) + run(" After|")
    + field("Empty", run("Must disappear"), complex) + run("|") + field("Missing", "", complex);
  const marked = run("Outside|") + `<w:bookmarkStart w:id="1" w:name="${escape(target)}"/>` + run(value.slice(0, 40), "<w:b/>")
    + run(value.slice(40)) + '<w:bookmarkEnd w:id="1"/>' + run("|Outside") + '<w:bookmarkStart w:id="2" w:name="Empty"/><w:bookmarkEnd w:id="2"/>';
  const paragraphs = complex ? [references, marked] : [marked, references];
  const source = document(paragraphs.map((text, index) => `<w:p>${index ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}${text}</w:p>`).join(""));
  const files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.pdf")!, pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 2);
  const {glyphs} = pdf.getPage(complex ? 0 : 1).evaluateDisplayList();
  const text = glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(text.replaceAll(" ", ""), ("Before " + value + " After||Error: Reference source not found").replaceAll(" ", ""));
  const content = glyphs.slice("Before ".length, text.indexOf(" After"));
  assert.ok(content.every(glyph => glyph.fontName.includes("Italic") && glyph.color.b === 1));
  assert.ok(new Set(content.map(glyph => glyph.matrix[5])).size > 1, "resolved text wraps before painting");
  const links = await PDFDocument.load(output), annotations = links.getPage(complex ? 0 : 1).node.Annots()!;
  const destination = annotations.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("D"), PDFArray);
  assert.equal(destination.get(0).toString(), links.getPage(complex ? 1 : 0).ref.toString());
  assert.deepEqual(files.get("/input.docx"), source);
});

for (const mode of ["storage failure", "cancel range", "cancel publication", "output limit"] as const)
it(`keeps resolved bookmark PDF atomic and bounded on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document('<w:p>' + field("Topic", run("Old reference"), true) + '<w:bookmarkStart w:id="1" w:name="Topic"/>'
    + run("Retained target ".repeat(mode === "storage failure" || mode === "cancel range" ? 1500 : 2)) + '<w:bookmarkEnd w:id="1"/></w:p>');
  const previous = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).startsWith("Retained target")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel range") controller.abort(failure);
    }
    return write.call(this, position, bytes);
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
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
