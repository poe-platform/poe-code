import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const styles = {
  missing: undefined,
  empty: "",
  defaults: "<w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault><w:pPrDefault><w:pPr/></w:pPrDefault></w:docDefaults>",
  normal: '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr/></w:style>'
};
type Margins = "no-section" | "omitted" | "empty" | 54 | 72;
function document(margins: Margins, style: keyof typeof styles = "missing", flow = false) {
  const paragraph = (text: string, right = false) => `<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto" w:before="0" w:after="0"/>${right ? '<w:jc w:val="right"/>' : ""}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const section = margins === "no-section" ? "" : `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>${typeof margins === "number" ? `<w:pgMar w:top="${margins * 20}" w:bottom="${margins * 20}" w:left="${margins * 20}" w:right="${margins * 20}"/>` : margins === "empty" ? "<w:pgMar/>" : ""}</w:sectPr>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${flow ? paragraph("Right edge", true) + Array.from({length: 70}, (_, i) => paragraph(`Line ${String(i + 1).padStart(2, "0")}`)).join("") : paragraph("Sample text")}${section}</w:body></w:document>`),
    ...(styles[style] === undefined ? {} : {"word/styles.xml": encode(`<w:styles ${namespace}>${styles[style]}</w:styles>`)})
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const buffered = route === "sync" || route === "async";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
// Recorded @matbee/libreoffice-converter 2.7.2 WASM geometry, with explicit Arial
// 12pt runs and single-line/zero paragraph spacing to isolate section defaults.
for (const route of ["command", "sync"] as const) {
  for (const style of Object.keys(styles) as (keyof typeof styles)[])
  for (const margins of ["no-section", "omitted", "empty", 54, 72] as const)
  it(`uses default DOCX margins with ${style} styles and ${margins} margins (${route})`, async () => {
    const pdf = await convert(document(margins, style), route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Sample text");
    const margin = margins === 54 ? 54 : 72;
    assert.equal(glyphs[0]!.matrix[4], margin + 0.1);
    for (const glyph of glyphs) {
      assert.ok(Math.abs(page.height - glyph.baselineY - margin - 11.25) < 0.001);
      assert.equal(glyph.fontSize, 12); assert.equal(glyph.fontName, "LiberationSans");
    }
  });
  for (const margins of ["no-section", "omitted", "empty", 54, 72] as const)
  it(`uses the full DOCX body frame for alignment and pagination with ${margins} margins (${route})`, async () => {
    const pdf = await convert(document(margins, "missing", true), route);
    assert.equal(pdf.pageCount, 2);
    const last = margins === 54 ? 48 : 45, top = margins === 54 ? 65.25 : 83.25;
    for (let index = 0; index < 2; index++) {
      const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      const lines = Array.from({length: index ? 70 - last : last}, (_, i) => `Line ${String(i + (index ? last : 0) + 1).padStart(2, "0")}`);
      if (!index) lines.unshift("Right edge");
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), lines.join(""));
      let offset = 0;
      for (const [line, text] of lines.entries()) {
        assert.ok(Math.abs(page.height - glyphs[offset]!.baselineY - top - line * 13.8) < 0.001);
        assert.equal(glyphs[offset]!.matrix[4], text === "Right edge" ? margins === 54 ? 500.1 : 482.1 : margins === 54 ? 54.1 : 72.1);
        offset += text.length;
      }
    }
  });
}
for (const route of ["file", "async"] as const)
it(`initializes absent DOCX sections through the ${route} wrapper`, async () => {
  const actual = await convert(document("no-section"), route), explicit = await convert(document(72), route);
  assert.deepEqual(actual.getPage(0).evaluateDisplayList(), explicit.getPage(0).evaluateDisplayList());
});
for (const failure of ["limit", "cancel", "storage"] as const)
it(`preserves output and cleans up default-margin conversion on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = document("no-section"), previous = encode("previous PDF"), controller = new AbortController();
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
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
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
