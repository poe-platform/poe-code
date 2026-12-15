import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedPdf} from "./retained-pdf-storage.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli} from "./index.js";

// Literal MediaBox edges recorded from @matbee/libreoffice-converter 2.7.2 WASM.
const edges = [[8000,399.996850393701],[8001,400.053543307087],[8002,400.110236220472],
  [8009,400.450393700787],[8010,400.507086614173],[8020,400.988976377953],
  [10001,498.897637795276],[10003,500.144881889764],[12240,612],[15840,792],
  [11906,595.303937007874],[16838,841.889763779528]] as const;
const encode = (text: string) => new TextEncoder().encode(text);
function document(width: number, height: number) {
  return createStoredZipArchive({'word/document.xml': encode(`<w:document xmlns:w="w"><w:body><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="100" w:right="100"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${width}" w:h="${height}"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command", filter = "pdf") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", filter, "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const bytes = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" || route === "async" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return {bytes, pdf: PdfDocument.load(bytes)};
  } finally {await fs.destroy();}
}
for (const route of ["sync", "async", "file", "command"] as const)
for (const axis of ["width", "height"] as const)
for (const [twips, expected] of edges)
if (route === "sync" || twips === 8010 || twips === 12240)
it(`serializes Writer ${axis} ${twips} through mm100 (${route})`, async () => {
  const {bytes, pdf} = await convert(document(axis === "width" ? twips : 12240, axis === "height" ? twips : 15840), route);
  const box = new TextDecoder().decode(bytes).match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/)!;
  assert.ok(Math.abs(Number(box[axis === "width" ? 1 : 2]) - expected) < 5e-13);
  assert.equal(pdf.pageCount, 1);
  const glyph = pdf.getPage(0).evaluateDisplayList().glyphs[0]!;
  assert.equal(glyph.unicode, "A");
  assert.ok(Math.abs(glyph.matrix[4] - 95.1) < 0.0001);
  const height = axis === "height" ? expected : 792;
  assert.ok(Math.abs(glyph.matrix[5] - (Math.trunc(height * 1000) / 1000 - 83.25)) < 0.0001);
});

function composition(letter = false) {
  const section = (height: number) => `<w:sectPr><w:footerReference w:type="default" r:id="footer"/><w:type w:val="nextPage"/><w:pgSz w:w="12240" w:h="${letter ? 15840 : height}"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:footer="720"/><w:pgBorders w:offsetFrom="page"><w:bottom w:val="single" w:sz="8" w:space="24"/></w:pgBorders></w:sectPr>`;
  const paragraph = (index: number, ending = "") => `<w:p><w:pPr><w:outlineLvl w:val="0"/>${ending}</w:pPr><w:bookmarkStart w:id="${index}" w:name="target${index}"/><w:commentRangeStart w:id="${index}"/><w:hyperlink r:id="external"><w:r><w:t>Body</w:t></w:r></w:hyperlink><w:commentRangeEnd w:id="${index}"/><w:bookmarkEnd w:id="${index}"/></w:p>`;
  return createStoredZipArchive({
    'word/document.xml': encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph(0, section(8000))}${paragraph(1)}${section(8010)}</w:body></w:document>`),
    'word/_rels/document.xml.rels': encode('<Relationships><Relationship Id="external" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org" TargetMode="External"/><Relationship Id="footer" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer.xml"/><Relationship Id="comments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'),
    'word/footer.xml': encode('<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Footer</w:t></w:r></w:p></w:ftr>'),
    'word/comments.xml': encode('<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0"><w:p><w:r><w:t>First</w:t></w:r></w:p></w:comment><w:comment w:id="1"><w:p><w:r><w:t>Second</w:t></w:r></w:p></w:comment></w:comments>')
  });
}
for (const route of ["sync", "file"] as const)
it(`keeps section layout, footer, border and selected-page origins consistent (${route})`, async () => {
  const full = await convert(composition(), route), control = await convert(composition(true), route);
  const selected = await convert(composition(), route, 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"2,1"},"Magnification":2}');
  assert.equal(full.pdf.pageCount, 2);
  for (let index = 0; index < 2; index++) {
    const page = full.pdf.getPage(index), display = page.evaluateDisplayList(), before = control.pdf.getPage(index).evaluateDisplayList();
    const bodyShift = index ? -391.493 : -392.004, footerShift = index ? 0.007 : -0.004;
    assert.equal(page.extractText(), control.pdf.getPage(index).extractText());
    assert.equal(display.glyphs.length, 10);
    const bodyStart = display.glyphs.map(glyph => glyph.unicode).join("").indexOf("Body");
    for (const [at, glyph] of display.glyphs.entries()) {
      assert.equal(glyph.matrix[4], before.glyphs[at]!.matrix[4]);
      assert.ok(Math.abs(glyph.matrix[5] - before.glyphs[at]!.matrix[5] - (at >= bodyStart && at < bodyStart + 4 ? bodyShift : footerShift)) < 0.00001);
    }
    assert.deepEqual({...selected.pdf.getPage(1 - index).evaluateDisplayList(), pageIndex: index}, display);
    assert.deepEqual(selected.pdf.getPage(1 - index).renderToPng({scale: 1}), page.renderToPng({scale: 1}));
    if (route === "file") {
      const rects = (bytes: Uint8Array) => [...new TextDecoder().decode(bytes).matchAll(/\/Rect \[([\d. -]+)\]/g)].map(match => match[1]!.split(" ").map(Number));
      const actual = rects(full.bytes), original = rects(control.bytes);
      assert.equal(actual.length, 4);
      for (let at = index * 2; at < index * 2 + 2; at++) for (const coordinate of [1, 3])
        assert.ok(Math.abs(actual[at]![coordinate]! - original[at]![coordinate]! - bodyShift) < 0.00001);
    }
  }
  const destinations = (bytes: Uint8Array) => [...new TextDecoder().decode(bytes).matchAll(/\/XYZ (?:null|[\d.]+) ([\d.]+) null/g)].map(match => Number(match[1]));
  if (route === "file") {
    const actual = destinations(full.bytes), original = destinations(control.bytes);
    assert.equal(actual.length, 2);
    assert.deepEqual(actual.map((y, index) => Math.round((y - original[index]!) * 1000)).sort(), [-392004, -391493].sort());
  }
});

// Named destinations also serve retained formats whose bookmarks are exposed directly.
it("maps an internal link to the destination page's origin after page reordering", async () => {
  const fs = createMemoryFuseFileSystem(), context = {fs, cwd: "/", env: {}, signal: new AbortController().signal};
  const storage = new PagedStorage(context), pdf = new RetainedPdf(storage, context);
  try {
    const uri = {position: await storage.append(encode("#target")), size: 7};
    await pdf.link(uri, [72, 300, 100, 312]);
    await pdf.finishPage({width: 612, height: 400});
    await pdf.bookmark({position: uri.position + 1, size: 6}, 72, 320.5);
    await pdf.finishPage({width: 612, height: 400.5});
    const output = await pdf.save({creator: "test", writerPageGeometry: true, filterOptions: '{"PageRange":"2,1"}'});
    let serialized = "";
    for await (const bytes of output.read()) serialized += new TextDecoder().decode(bytes);
    assert.ok(serialized.includes("/Rect [72 299.996 100 311.996]"));
    assert.ok(serialized.includes("/D [6 0 R /XYZ 72 320.507 null]"));
  } finally {await storage.close(); await fs.destroy();}
});

for (const failure of ["limit", "cancel", "storage"] as const)
it(`keeps custom-page publication atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = document(8001, 8010), previous = encode("previous PDF"), controller = new AbortController();
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (new TextDecoder().decode(bytes).includes("/MediaBox")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("page storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const conversion = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1000} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "storage") assert.equal((await conversion).exitCode, 1);
    else await assert.rejects(conversion, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
