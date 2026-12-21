import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { CosByteLexer, parseContentOperators, PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    for (const page of pdf.getPages()) {
      const bytes = page.getRawContentStream(), lexer = new CosByteLexer(bytes), operators: string[] = [];
      for (let token = lexer.nextToken(); token; token = lexer.nextToken()) if (token.kind === "keyword") operators.push(token.value);
      assert.deepEqual(operators, [...parseContentOperators(bytes)].map(command => command.operator), "valid operator boundaries");
    }
    return pdf;
  } finally { await fs.destroy(); }
}

// LibreOffice WASM 24.8.8, converter 2.7.2: gray shadows offset right/down.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["header", "footer"] as const)
for (const variant of route === "command" || route === "sync"
  ? ["plain", "direct", "off", "inherited", "reset", "small"] : ["direct"]) {
  it(`preserves ${kind} shadow ${variant} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-shadow/shadow-context-next-${kind}-${variant}.docx`, import.meta.url)));
    const page = (await convert(input, route)).getPage(0), display = page.evaluateDisplayList();
    const story = display.glyphs.filter(g => g.actualText !== "").filter(g => kind === "header" ? g.baselineY > 730 : g.baselineY < 70);
    assert.equal(story.map(g => g.unicode).join(""), "Before HH HH After");
    const active = ["direct", "inherited", "small"].includes(variant);
    const shadows = display.glyphs.filter(g => g.actualText === "" && g.unicode !== " ");
    assert.equal(shadows.length, active ? 4 : 0);
    assert.equal(display.paths.length, 0, "shadows use font glyphs");
    const target = story.slice(7, 12).filter(g => g.unicode === "H");
    for (const glyph of target) {
      assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
      assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
    for (const [index, shadow] of shadows.entries()) {
      const foreground = target[index]!;
      assert.ok(display.operations!.findIndex(op => op.value === shadow) < display.operations!.findIndex(op => op.value === foreground), "shadow paints before foreground");
      assert.deepEqual(shadow.color, {r: 192 / 255, g: 192 / 255, b: 192 / 255});
      assert.equal(shadow.fontName, foreground.fontName);
      assert.equal(shadow.advanceWidth, foreground.advanceWidth);
      const offset = variant === "small" ? 0.5 : 1.1;
      assert.ok(Math.abs(shadow.matrix[4] - foreground.matrix[4] - offset) < 0.001);
      assert.ok(Math.abs(shadow.baselineY - foreground.baselineY + offset) < 0.001);
    }
    const body = display.glyphs.filter(g => g.actualText !== "" && !story.includes(g));
    assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  });
}

const encode = (text: string) => new TextEncoder().encode(text);
const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const run = (text: string, properties = "", family = "Arial") => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="48"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(story: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}" xmlns:r="${relationships}"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/header.xml": encode(`<w:hdr xmlns:w="${namespace}">${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr xmlns:w="${namespace}">${story}</w:ftr>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${styles}</w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${["header", "footer"].map(name => `<Relationship Id="${name}" Type="${relationships}/${name}" Target="${name}.xml"/>`).join("")}</Relationships>`)
  });
}

for (const route of ["command", "sync"] as const) {
  it(`keeps adjacent shadow states and inherited resets distinct (${route})`, async () => {
    const styles = '<w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:shadow/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/><w:rPr><w:shadow/></w:rPr></w:style>';
    const source = document(`<w:p>${run("H")}${run("H", '<w:shadow/>')}${run("H")}${run("H", '<w:rStyle w:val="Base"/>')}${run("H", '<w:rStyle w:val="Child"/>')}${["0", "false", "off"].map(value => run("H", `<w:rStyle w:val="Base"/><w:shadow w:val="${value}"/>`)).join("")}</w:p>`, styles);
    const {glyphs, paths} = (await convert(source, route)).getPage(0).evaluateDisplayList();
    assert.equal(paths.length, 0);
    assert.equal(glyphs.filter(g => g.actualText === "").length, 6);
    assert.equal(glyphs.filter(g => g.actualText !== "" && g.unicode === "H").length, 16);
    assert.equal(glyphs.filter(g => g.unicode !== "H").map(g => g.unicode).join(""), "Body");
  });
  it(`keeps shadow geometry through tracking, kerning, scaling, wrapping and tables (${route})`, async () => {
    const story = (effect: string) => `<w:p>${run("Before ")}${run("HAV ".repeat(8), `<w:w w:val="150"/><w:spacing w:val="20"/><w:kern w:val="0"/><w:position w:val="-4"/>${effect}`)}${run("After")}</w:p><w:tbl><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"/></w:tcPr><w:p>${run("HH", effect)}</w:p></w:tc></w:tr></w:tbl>`;
    const actual = (await convert(document(story('<w:shadow/>')), route)).getPage(0).evaluateDisplayList();
    const plain = (await convert(document(story("")), route)).getPage(0).evaluateDisplayList();
    const geometry = (g: PdfPlacedGlyph) => ({text: g.unicode, matrix: g.matrix, size: g.fontSize, font: g.fontName, width: g.advanceWidth, color: g.color});
    assert.deepEqual(actual.glyphs.filter(g => g.actualText !== "").map(geometry), plain.glyphs.map(geometry));
    assert.deepEqual(actual.paths, plain.paths);
    const shadows = actual.glyphs.filter(g => g.actualText === "" && g.unicode !== " ");
    assert.equal(shadows.length, 52);
    const target = actual.glyphs.filter(g => g.actualText !== "" && ["H", "A", "V"].includes(g.unicode));
    for (const shadow of shadows) {
      assert.ok(target.some(g => g.fontName === shadow.fontName && g.unicode === shadow.unicode
        && Math.abs(g.advanceWidth - shadow.advanceWidth) < 1e-9 && Math.abs(shadow.matrix[4] - g.matrix[4] - 1.1) < 0.001
        && Math.abs(shadow.baselineY - g.baselineY + 1.1) < 0.001));
    }
  });
}
for (const route of ["command", "sync"] as const) it(`preserves mixed font, style, color and decorations (${route})`, async () => {
  const story = (effect: string) => `<w:p>${run("AVab", `${effect}<w:b/><w:color w:val="3466A3"/><w:spacing w:val="20"/><w:w w:val="150"/><w:strike/>`)}${run("To", `${effect}<w:i/><w:color w:val="000000"/><w:kern w:val="0"/><w:highlight w:val="yellow"/>`, "Times New Roman")}${run("pq", `${effect}<w:b/><w:i/><w:color w:val="008000"/><w:w w:val="80"/><w:vertAlign w:val="superscript"/>`, "Courier New")}${run("Plain")}</w:p>`;
  const actualPage = (await convert(document(story("<w:shadow/>")), route)).getPage(0);
  const plainPage = (await convert(document(story("")), route)).getPage(0);
  assert.equal(actualPage.extractText(), plainPage.extractText());
  const actual = actualPage.evaluateDisplayList(), plain = plainPage.evaluateDisplayList();
  assert.deepEqual(actual.paths, plain.paths, "highlight and strike geometry unchanged");
  const geometry = (g: PdfPlacedGlyph) => ({text: g.unicode, matrix: g.matrix, size: g.fontSize, font: g.fontName, width: g.advanceWidth, color: g.color});
  const foreground = actual.glyphs.filter(g => g.actualText !== "");
  assert.deepEqual(foreground.map(geometry), plain.glyphs.map(geometry));
  const shadows = actual.glyphs.filter(g => g.actualText === "");
  assert.equal(shadows.map(g => g.unicode).join(""), "AVabTopqAVabTopq");
  for (const shadow of shadows) {
    const target = foreground.find(g => g.unicode === shadow.unicode && Math.abs(g.baselineY - shadow.baselineY) < 2)!;
    assert.equal(shadow.fontName, target.fontName);
    assert.equal(shadow.fontSize, target.fontSize);
    assert.ok(Math.abs(shadow.advanceWidth - target.advanceWidth) < 1e-9);
    assert.deepEqual(shadow.matrix.slice(0, 4), target.matrix.slice(0, 4));
    const offset = target.matrix[4] < shadow.matrix[4] ? shadow.matrix[4] - target.matrix[4] : 0;
    assert.ok(offset > 0 && offset < 2);
    assert.ok(Math.abs(shadow.baselineY - target.baselineY + offset) < 0.001);
    const gray = target.color.r === 0 && target.color.g === 0 && target.color.b === 0 ? 192 / 255 : 0;
    assert.deepEqual(shadow.color, {r: gray, g: gray, b: gray});
  }
});

for (const mode of ["success", "output limit", "cancellation", "storage failure"] as const)
it(`keeps story storage bounded and output atomic on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("HH", '<w:shadow/>')}</w:p>`), previous = encode("existing PDF");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let painted = false, reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); writes++;
    if (new TextDecoder().decode(bytes).includes("/Artifact << /ActualText <> >>")) {
      painted = true;
      if (mode === "cancellation") controller.abort();
      if (mode === "storage failure") throw new Error("shadow storage failure");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (mode === "success" || mode === "storage failure") assert.equal((await operation).exitCode, mode === "success" ? 0 : 1);
    else await assert.rejects(operation, mode === "cancellation" ? {name: "AbortError"} : /Output byte limit exceeded/);
    assert.ok(painted, "reached the shadow font drawing");
    assert.ok(reads > 0 && writes > 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (mode === "success") {
      const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
      assert.equal(page.evaluateDisplayList().glyphs.filter(g => g.actualText === "").length, 4);
    } else assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
