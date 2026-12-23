import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { CosByteLexer, dictGet, parseContentOperators, PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-shadow/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":"true"}}', "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    const streams = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).getRawContentStream());
    for (const {value} of pdf.cos.objects.values()) {
      if (value.kind !== "stream") continue;
      const subtype = dictGet(value.dict, "Subtype");
      if (subtype?.kind === "name" && subtype.decoded === "Form") streams.push(pdf.cos.decodeStream(value));
    }
    for (const bytes of streams) {
      const lexer = new CosByteLexer(bytes);
      const operators: string[] = [];
      for (let token = lexer.nextToken(); token; token = lexer.nextToken()) {
        if (token.kind === "keyword") operators.push(token.value);
      }
      // Content parsing repairs joined operators such as EMCBT. Check the raw
      // tokens too: valid exports must not rely on a reader repairing them.
      assert.deepEqual(operators, [...parseContentOperators(bytes)].map(command => command.operator), "PDF operators have valid token boundaries");
    }
    return pdf;
  } finally { await fs.destroy(); }
}

// Actual LibreOffice WASM 24.8.8, converter 2.7.2. Exclude its duplicate shadow
// text: our secondary paint must leave authored glyphs and accessible text once.
for (const route of ["command", "file", "async", "sync"] as const) for (const sample of measurements)
it(`preserves body shadow ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-shadow/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList(), glyphs = display.glyphs.filter(g => g.actualText !== "");
  const shadows = [...display.paths, ...display.glyphs.filter(g => g.actualText === "" && g.unicode.trim()).map(g => ({segments: g.outline!.segments, fillColor: g.color}))];
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.text, "authored glyphs occur once");
  assert.equal(page.extractText().split("HAMBURG").length, 2);
  const first = glyphs[0]!, reference = sample.glyphs[0]!;
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.fontName.replaceAll("-", ""), expected.font.replaceAll("-", ""));
    assert.equal(glyph.fontSize, expected.size);
    assert.deepEqual(glyph.color, expected.color);
    assert.ok(Math.abs(glyph.matrix[4] - first.matrix[4] - expected.x + reference.x) < 0.2, `glyph ${index} x`);
    assert.ok(Math.abs(glyph.baselineY - first.baselineY - expected.y + reference.y) < 0.06, `glyph ${index} baseline`);
  }
  assert.equal(shadows.length, sample.offset ? 7 : 0, "one decorative paint per shadowed glyph");
  const target = glyphs.slice(sample.text.indexOf("HAMBURG"), sample.text.indexOf("HAMBURG") + 7);
  for (const [index, path] of shadows.entries()) {
    const foreground = target[index]!.outline!;
    assert.deepEqual(Object.values(path.fillColor!).map(v => Math.round(v * 255)), sample.shadow);
    assert.equal(path.segments.length, foreground.segments.length);
    for (const [i, segment] of path.segments.entries()) {
      const original = foreground.segments[i]!;
      assert.equal(segment.kind, original.kind);
      for (const key of ["x", "x1", "x2", "y", "y1", "y2"] as const) {
        if (key in segment && key in original) {
          const value = (segment as unknown as Record<string, number>)[key]!;
          const expected = (original as unknown as Record<string, number>)[key]! + (key.startsWith("x") ? sample.offset : -sample.offset);
          assert.ok(Math.abs(value - expected) < 0.001, `${index}/${i}/${key}: ${value} != ${expected}`);
        }
      }
    }
  }
});

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
for (const route of ["command", "file", "async"] as const)
it(`preserves mixed Arabic body shadow operators and foreground (${route})`, async () => {
  const input = (shadow: boolean) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:cs="Arial"/><w:color w:val="000000"/><w:sz w:val="48"/><w:szCs w:val="48"/>${shadow ? '<w:shadow/>' : ''}</w:rPr><w:t>سلام ABC سلام</w:t></w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)});
  const control = (await convert(input(false), route)).getPage(0);
  const page = (await convert(input(true), route)).getPage(0);
  const paint = page.evaluateDisplayList(), plain = control.evaluateDisplayList();
  assert.equal(page.extractText(), control.extractText());
  assert.equal(page.extractText().split("ABC").length, 2, "authored text occurs once");
  assert.deepEqual(paint.glyphs.filter(g => g.actualText !== "").map(({textShow: _textShow, ...glyph}) => glyph), plain.glyphs.map(({textShow: _textShow, ...glyph}) => glyph), "shaping, foreground and following paragraph stay unchanged");
  const shadows = [...paint.paths.map(path => path.fillColor!), ...paint.glyphs.filter(g => g.actualText === "" && g.unicode.trim()).map(g => g.color)];
  assert.equal(plain.paths.length, 0);
  assert.ok(shadows.length > 0);
  assert.ok(shadows.every(color => Object.values(color).every(value => Math.round(value * 255) === 192)));
});

for (const route of ["command", "sync"] as const) for (const source of ["defaults", "paragraph", "character", "child", "reset"] as const)
it(`resolves ${source} shadow and keeps wrapped ordinary runs (${route})`, async () => {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:pStyle w:val="Paragraph"/></w:pPr>
      <w:r><w:rPr>${["character", "child", "reset"].includes(source) ? '<w:rStyle w:val="Child"/>' : ""}${source === "reset" ? '<w:shadow w:val="0"/>' : ""}</w:rPr><w:t>${"Hamburg ".repeat(24)}</w:t></w:r>
      <w:r><w:rPr><w:shadow w:val="off"/></w:rPr><w:t>After</w:t></w:r></w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${source === "defaults" ? '<w:shadow/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:shadow/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Paragraph">${source === "paragraph" ? '<w:basedOn w:val="Base"/>' : ""}</w:style>
      <w:style w:type="character" w:styleId="Shadow"><w:name w:val="Shadow"/><w:rPr><w:shadow/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Shadow"/>${source === "child" ? '<w:rPr><w:shadow/></w:rPr>' : ""}</w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const page = (await convert(input, route)).getPage(0), display = page.evaluateDisplayList();
  const glyphs = display.glyphs.filter(g => g.actualText !== ""), shadows = display.glyphs.filter(g => g.actualText === "" && g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join("").split("Hamburg").length, 25);
  assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 1);
  assert.equal(shadows.length, source === "reset" ? 0 : 7 * 24);
});

for (const failure of ["output limit", "cancellation", "storage"] as const) it(`keeps source and existing output on shadow conversion ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-shadow/direct.docx", import.meta.url)));
  const previous = new TextEncoder().encode("existing PDF");
  let injected = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("/Artifact")) {
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("shadow storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, /Output byte limit exceeded/);
    assert.ok(injected, "failure occurs after shadow painting starts");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

// Pair kerning selects the separate shaped renderer; these controls exercise font text shows.
for (const route of ["command", "sync"] as const) for (const properties of [
  '<w:rFonts w:ascii="Arial"/><w:w w:val="150"/><w:spacing w:val="40"/><w:vertAlign w:val="superscript"/>',
  '<w:rFonts w:ascii="Courier New"/><w:b/><w:i/><w:smallCaps/><w:position w:val="4"/>',
  '<w:rFonts w:ascii="Helvetica"/><w:color w:val="070707"/>',
  '<w:rFonts w:ascii="Times"/><w:color w:val="080808"/>'
]) it(`keeps glyph geometry with shadow and ${properties} (${route})`, async () => {
  const input = (shadow: boolean) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:rPr>${properties}<w:kern w:val="0"/><w:sz w:val="48"/>${shadow ? '<w:shadow/>' : ''}</w:rPr><w:t>Hamburg</w:t></w:r><w:r><w:rPr><w:kern w:val="0"/></w:rPr><w:t>After</w:t></w:r></w:p></w:body></w:document>`)});
  const paint = (await convert(input(true), route)).getPage(0).evaluateDisplayList();
  const control = (await convert(input(false), route)).getPage(0).evaluateDisplayList();
  // Text-show ordinals and resource identifiers may differ; the physical glyphs do not.
  const geometry = (glyphs: typeof paint.glyphs) => glyphs.map(g => ({text: g.unicode, matrix: g.matrix, size: g.fontSize, font: g.fontName, color: g.color}));
  assert.deepEqual(geometry(paint.glyphs.filter(g => g.actualText !== "")), geometry(control.glyphs));
  const shadows = paint.glyphs.filter(g => g.actualText === "" && g.unicode.trim());
  assert.equal(shadows.length, 7);
  assert.equal(paint.paths.length, 0);
  assert.equal(control.paths.length, 0);
  const color = properties.includes('080808') ? 0 : 192;
  for (const glyph of shadows) assert.deepEqual(Object.values(glyph.color).map(v => Math.round(v * 255)), [color, color, color]);
});

it("paints shaped body shadows with bounded storage and one authored text layer", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); return write.call(this, position, bytes);
  });
  const input = (shadow: boolean) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:color w:val="000000"/><w:sz w:val="48"/>${shadow ? '<w:shadow/>' : ''}</w:rPr><w:t>Hamburg</w:t></w:r></w:p></w:body></w:document>`)});
  const page = (await convert(input(true), "command")).getPage(0), paint = page.evaluateDisplayList();
  const control = (await convert(input(false), "command")).getPage(0).evaluateDisplayList();
  assert.equal(page.extractText(), "Hamburg");
  assert.deepEqual(paint.glyphs.filter(g => g.actualText !== "").map(({textShow: _textShow, ...glyph}) => glyph), control.glyphs.map(({textShow: _textShow, ...glyph}) => glyph));
  assert.equal(paint.paths.length + paint.glyphs.filter(g => g.actualText === "" && g.unicode.trim()).length, 7);
  assert.ok(largestRead <= 16384, `read ${largestRead}`);
  assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
});

for (const route of ["command", "sync"] as const) for (const shaped of [false, true]) {
  if (shaped && route === "sync") continue;
  it(`uses the resolved default foreground for shadow contrast (${route}, shaped=${shaped})`, async () => {
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
      `<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr>${shaped ? '<w:bidi/>' : '<w:pStyle w:val="Heading1"/>'}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:kern w:val="0"/><w:shadow/></w:rPr><w:t>Heading</w:t></w:r></w:p></w:body></w:document>`),
      "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/><w:rPr><w:color w:val="365F91"/></w:rPr></w:style></w:styles>`)});
    const display = (await convert(input, route)).getPage(0).evaluateDisplayList();
    const glyphs = display.glyphs.filter(g => g.actualText !== "");
    const paths = [...display.paths, ...display.glyphs.filter(g => g.actualText === "" && g.unicode.trim()).map(g => ({fillColor: g.color}))];
    // Native default body text is black; the Heading1 control remains colored.
    if (shaped) for (const glyph of glyphs) assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    else assert.ok(glyphs.every(g => g.color.r > 0), "the heading foreground is colored");
    assert.equal(paths.length, 7);
    for (const path of paths) assert.deepEqual(Object.values(path.fillColor!).map(value => Math.round(value * 255)),
      shaped ? [192, 192, 192] : [0, 0, 0], "shadow contrast follows the resolved foreground");
  });
}
