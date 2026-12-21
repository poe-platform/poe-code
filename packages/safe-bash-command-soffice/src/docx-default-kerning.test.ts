import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml} from "@poe-code/safe-fs/xml";
import {docxStyleFonts} from "./docx-style-fonts.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const styles = {
  missing: undefined,
  empty: "",
  normal: '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr/></w:style>',
  defaults: '<w:docDefaults><w:rPrDefault/></w:docDefaults>'
};
const text = "AVATAR 11 To WA";
const kern = (value: number) => `<w:kern w:val="${value}"/>`;
const run = (properties = "", value = text, formatted = true) => `<w:r>${formatted ? `<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:color w:val="123456"/>${properties}</w:rPr>` : properties ? `<w:rPr>${properties}</w:rPr>` : ""}<w:t>${value}</w:t></w:r>`;
const paragraph = (body: string, properties = "") => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>${properties}</w:pPr>${body}</w:p>`;
function document(body: string, definitions: string | undefined = undefined, width = 12240) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${body}<w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`),
    ...(definitions === undefined ? {} : {"word/styles.xml": encode(`<w:styles ${namespace}>${definitions}</w:styles>`)})
  });
}
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
function lines(pdf: PdfDocument) {
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  return [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y));
}
// Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0: absent rPrDefault enables
// kerning; an empty rPrDefault disables it. Nonzero 20 and 32 both enable it
// at 12pt. The enabled paint rounding residual is independent of this default.
for (const route of ["command", "sync"] as const) {
  for (const [name, definitions] of Object.entries(styles))
  it(`selects implicit DOCX kerning with ${name} styles (${route})`, async () => {
    const pdf = await convert(document([undefined, 0, 20, 32].map(value => paragraph(run(value === undefined ? "" : kern(value)))).join(""), definitions), route);
    const actual = lines(pdf);
    assert.equal(actual.length, 4);
    for (const line of actual) {
      assert.equal(line.map(g => g.unicode).join(""), text);
      assert.ok(line.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    }
    const offsets = actual.map(line => line.map(g => g.matrix[4] - line[0]!.matrix[4]));
    assert.deepEqual(offsets[0], offsets[name === "defaults" ? 1 : 2]);
    assert.deepEqual(offsets[2], offsets[3]);
    assert.notDeepEqual(offsets[1], offsets[2]);
    assert.ok(Math.abs(actual[1]![1]!.matrix[4] - 62.092) < 0.001);
    assert.ok(Math.abs(actual[2]![1]!.matrix[4] - 61.216) < 0.1);
    assert.ok(Math.abs(actual[1]!.at(-1)!.matrix[4] - 150.676) < 0.001);
    assert.ok(Math.abs(actual[2]!.at(-1)!.matrix[4] - 144.316) < 0.1);
  });

  it(`initializes kerning without any run properties (${route})`, async () => {
    const implicit = await convert(document(paragraph(run("", text, false))), route);
    const explicit = await convert(document(paragraph(run(kern(20), text, false))), route);
    assert.deepEqual(implicit.getPage(0).evaluateDisplayList(), explicit.getPage(0).evaluateDisplayList());
  });

  for (const defaults of [undefined, 0, 32])
  it(`preserves kerning inheritance and direct resets with default ${defaults} (${route})`, async t => {
    const definitions = (defaults === undefined ? "" : `<w:docDefaults><w:rPrDefault><w:rPr>${kern(defaults)}</w:rPr></w:rPrDefault></w:docDefaults>`)
      + '<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:kern w:val="0"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>'
      + '<w:style w:type="character" w:styleId="On"><w:name w:val="On"/><w:rPr><w:kern w:val="32"/></w:rPr></w:style><w:style w:type="character" w:styleId="Inherited"><w:name w:val="Inherited"/><w:basedOn w:val="On"/></w:style>';
    const selector = '<w:pStyle w:val="Child"/>', character = '<w:rStyle w:val="Inherited"/>';
    const body = paragraph(run()) + paragraph(run(), selector) + paragraph(run(character), selector)
      + paragraph(run(character + kern(0)), selector) + paragraph(run(kern(32)), selector) + paragraph(run());
    const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="10080"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${body}</w:tc></w:tr></w:tbl>`;
    const expected = [defaults !== 0, false, true, false, true, defaults !== 0];
    const tableKerning: boolean[] = [];
    if (route === "command") {
      const readTable = RetainedOfficeBlocks.prototype.table;
      t.mock.method(RetainedOfficeBlocks.prototype, "table", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof readTable>) {
        const result = await readTable.apply(this, args);
        if (result && !tableKerning.length) for await (const style of result.styles!(0, 0)) tableKerning.push(!!style.autoKerning);
        return result;
      });
    } else {
      const resolve = docxStyleFonts(encode(`<w:styles ${namespace}>${definitions}</w:styles>`), true);
      const cell = parseXml(`<w:tc ${namespace}>${body}</w:tc>`);
      for (const paragraph of cell.children) tableKerning.push(resolve(paragraph, paragraph.children.find(node => node.localName === "r")!).autoKerning);
    }
    const actual = lines(await convert(document(body + table, definitions), route));
    assert.deepEqual(tableKerning, expected);
    assert.equal(actual.length, 12);
    const offsets = actual.map(line => line.map(g => g.matrix[4] - line[0]!.matrix[4]));
    const enabled = offsets[2], disabled = offsets[1];
    assert.notDeepEqual(enabled, disabled);
    for (const [i, on] of expected.entries()) assert.deepEqual(offsets[i], on ? enabled : disabled);
  });

  it(`uses implicit kerning for line fitting and restores it after a reset (${route})`, async () => {
    const value = "AVATAR To WA After";
    const body = paragraph(run("", value)) + paragraph(run(kern(0), value)) + paragraph(run("", value));
    const actual = lines(await convert(document(body, undefined, 4420), route));
    assert.deepEqual(actual.map(line => line.map(g => g.unicode).join("").trim()), [value, "AVATAR To WA", "After", value]);
  });
}

for (const failure of ["none", "storage", "cancel", "limit"] as const)
it(`keeps implicit kerning IO bounded and output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = document(paragraph(run())), previous = encode("previous PDF"), controller = new AbortController();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw new Error("kerning storage failed");
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel") controller.abort();
        yield bytes;
      }
    })(), options);
    let stderr = "";
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "none") {
      assert.equal((await operation).exitCode, 0, stderr);
      assert.ok(reads && writes && published);
    } else {
      if (failure === "storage") {
        assert.equal((await operation).exitCode, 1);
        assert.ok(stderr.includes("kerning storage failed"));
      } else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /Output byte limit exceeded/);
      if (failure === "cancel") assert.ok(published);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
