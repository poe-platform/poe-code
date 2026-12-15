import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { CosByteLexer, parseContentOperators, PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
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
    const story = display.glyphs.filter(g => kind === "header" ? g.baselineY > 730 : g.baselineY < 70);
    assert.equal(story.map(g => g.unicode).join(""), "Before HH HH After");
    const active = ["direct", "inherited", "small"].includes(variant);
    assert.equal(display.paths.length, active ? 4 : 0);
    const target = story.slice(7, 12).filter(g => g.unicode === "H");
    for (const glyph of target) {
      assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
      assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
    for (const [index, path] of display.paths.entries()) {
      assert.ok(display.operations!.findIndex(op => op.value === path) < display.operations!.findIndex(op => op.value === target[index]), "shadow paints before foreground");
      assert.deepEqual(Object.values(path.fillColor!).map(v => Math.round(v * 255)), [192,192,192]);
      const foreground = target[index]!.outline!;
      const offset = variant === "small" ? 0.5 : 1.1;
      assert.equal(path.segments.length, foreground.segments.length);
      for (const [i, segment] of path.segments.entries()) {
        const original = foreground.segments[i]!;
        for (const key of ["x", "x1", "x2", "y", "y1", "y2"] as const) {
          if (key in segment && key in original) {
            const actual = (segment as unknown as Record<string, number>)[key]!;
            const expected = (original as unknown as Record<string, number>)[key]! + (key.startsWith("x") ? offset : -offset);
            assert.ok(Math.abs(actual - expected) < 0.001);
          }
        }
      }
    }
    const body = display.glyphs.filter(g => !story.includes(g));
    assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  });
}

const encode = (text: string) => new TextEncoder().encode(text);
const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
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
    const styles = '<w:style w:type="character" w:styleId="Base"><w:rPr><w:shadow/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/><w:rPr><w:shadow/></w:rPr></w:style>';
    const source = document(`<w:p>${run("H")}${run("H", '<w:shadow/>')}${run("H")}${run("H", '<w:rStyle w:val="Base"/>')}${run("H", '<w:rStyle w:val="Child"/>')}${["0", "false", "off"].map(value => run("H", `<w:rStyle w:val="Base"/><w:shadow w:val="${value}"/>`)).join("")}</w:p>`, styles);
    const {glyphs, paths} = (await convert(source, route)).getPage(0).evaluateDisplayList();
    assert.equal(paths.length, 6);
    assert.equal(glyphs.filter(g => g.unicode === "H").length, 16);
    assert.equal(glyphs.filter(g => g.unicode !== "H").map(g => g.unicode).join(""), "Body");
  });
  it(`keeps shadow geometry through tracking, kerning, scaling, wrapping and tables (${route})`, async () => {
    const story = (effect: string) => `<w:p>${run("Before ")}${run("HAV ".repeat(8), `<w:w w:val="150"/><w:spacing w:val="20"/><w:kern w:val="0"/><w:position w:val="-4"/>${effect}`)}${run("After")}</w:p><w:tbl><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"/></w:tcPr><w:p>${run("HH", effect)}</w:p></w:tc></w:tr></w:tbl>`;
    const actual = (await convert(document(story('<w:shadow/>')), route)).getPage(0).evaluateDisplayList();
    const plain = (await convert(document(story("")), route)).getPage(0).evaluateDisplayList();
    const geometry = (g: PdfPlacedGlyph) => ({text: g.unicode, matrix: g.matrix, size: g.fontSize, font: g.fontName, width: g.advanceWidth, color: g.color});
    assert.deepEqual(actual.glyphs.map(geometry), plain.glyphs.map(geometry));
    assert.equal(actual.paths.length, 52);
    const target = actual.glyphs.filter(g => ["H", "A", "V"].includes(g.unicode));
    for (const path of actual.paths) {
      const first = path.segments[0]!;
      assert.ok(target.some(g => {
        const original = g.outline?.segments[0];
        return original && "x" in original && "x" in first && "y" in original && "y" in first && Math.abs(first.x - original.x - 1.1) < 0.001 && Math.abs(first.y - original.y + 1.1) < 0.001;
      }));
    }
  });
}
for (const failure of ["output limit", "cancellation"] as const) it(`keeps story source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("HH", '<w:shadow/>')}</w:p>`), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (failure === "cancellation") setTimeout(() => controller.abort(), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
