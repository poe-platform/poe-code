import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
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
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function paint(glyph: PdfPlacedGlyph, outlined: boolean, red = false) {
  assert.equal(glyph.renderMode ?? 0, outlined ? 2 : 0, `render mode for ${glyph.unicode}`);
  assert.deepEqual(glyph.color, outlined ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0});
  if (outlined && glyph.unicode.trim()) {
    assert.ok(glyph.outline, "embedded glyph paint is available");
    assert.deepEqual(glyph.outline.fillColor, {r: 1, g: 1, b: 1});
    assert.deepEqual(glyph.outline.strokeColor, {r: red ? 0.8 : 0, g: 0, b: 0});
    assert.equal(glyph.outline.strokeWidth, 0.25);
  }
}
// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2): white glyph interiors,
// foreground contours at 0.25pt, with ordinary neighboring runs.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["header", "footer"] as const)
for (const variant of route === "file" || route === "async" ? ["direct"] : ["plain", "direct", "off", "inherited", "reset", "small"]) {
  it(`preserves supplied ${kind} outline ${variant} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-outline/outline-context-next-${kind}-${variant}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const story = glyphs.filter(g => kind === "header" ? g.baselineY > 730 : g.baselineY < 70);
    assert.equal(story.map(g => g.unicode).join(""), "Before HH HH After");
    const outlined = ["direct", "inherited", "small"].includes(variant);
    story.forEach((glyph, index) => paint(glyph, outlined && index >= 7 && index < 12));
    for (const glyph of story.slice(7, 12)) {
      assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
      assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
      assert.equal(glyph.baselineY, story[0]!.baselineY);
    }
    // Compact WASM measurements: the effect does not move or resize the text.
    assert.ok(Math.abs(story[7]!.matrix[4] - 128.8) < 0.2);
    assert.ok(Math.abs(story[7]!.baselineY - (kind === "header" ? variant === "small" ? 744.75 : 733.45 : variant === "small" ? 50.6 : 53.1)) < 0.05);
    if (route === "command" && ["plain", "direct", "small"].includes(variant)) {
      const glyph = story[7]!, scale = 4, size = glyph.fontSize;
      const left = Math.floor(glyph.matrix[4] * scale), top = Math.floor((792 - glyph.baselineY - size) * scale);
      const bitmap = pdf.getPage(0).renderToBitmap({scale, cropRect: {x: left, y: top, width: Math.ceil(size * scale), height: Math.ceil(size * scale)}});
      const channel = (x: number) => bitmap.data[(Math.floor((792 - glyph.baselineY - size / 4) * scale) - top) * bitmap.width * 4 + (Math.floor((glyph.matrix[4] + x) * scale) - left) * 4]!;
      // Inside the H's left stem: white for outlines, black for ordinary text.
      assert.equal(channel(size * 0.129), outlined ? 255 : 0);
      // The outside edge of that stem remains painted in the foreground color.
      assert.ok(Math.min(...[0.077, 0.082, 0.087].map(offset => channel(size * offset))) < 180);
    }
    const body = glyphs.filter(g => !story.includes(g));
    assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
    body.forEach(g => paint(g, false));
  });
}

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(story: string, styles = "", note = "", kind = "footnote") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}" xmlns:r="${relationships}"><w:body><w:p>${run("Body")}${note ? `<w:r><w:${kind}Reference w:id="1"/></w:r>` : ""}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/header.xml": encode(`<w:hdr xmlns:w="${namespace}">${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr xmlns:w="${namespace}">${story}</w:ftr>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${styles}</w:styles>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p>${note}</w:p></w:${kind}></w:${kind}s>`),
    "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${["header", "footer", ...(note ? [`${kind}s`] : [])].map(name => `<Relationship Id="${name}" Type="${relationships}/${name}" Target="${name}.xml"/>`).join("")}</Relationships>`)
  });
}
for (const route of ["command", "sync"] as const) {
  it(`keeps adjacent outline-only changes, inherited settings and off values distinct (${route})`, async () => {
    const styles = '<w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:outline/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/><w:rPr><w:outline/></w:rPr></w:style>';
    const source = document(`<w:p>${run("H")}${run("H", '<w:outline/>')}${run("H")}${run("H", '<w:rStyle w:val="Base"/>')}${run("H", '<w:rStyle w:val="Child"/>')}${["0", "false", "off"].map(value => run("H", `<w:rStyle w:val="Base"/><w:outline w:val="${value}"/>`)).join("")}</w:p>`, styles);
    const glyphs = (await convert(source, route)).getPage(0).evaluateDisplayList().glyphs;
    for (const story of [glyphs.filter(g => g.baselineY > 730), glyphs.filter(g => g.baselineY < 70)]) {
      assert.equal(story.map(g => g.unicode).join(""), "HHHHHHHH");
      story.forEach((glyph, index) => paint(glyph, index === 1 || index === 3 || index === 4));
    }
  });
  it(`preserves foreground-colored contours on ordinary runs and page fields (${route})`, async () => {
    const properties = '<w:outline/><w:color w:val="CC0000"/>';
    const source = document(`<w:p>${run("H", properties)}<w:fldSimple w:instr="PAGE">${run("9", properties)}</w:fldSimple>${run("Z")}</w:p>`);
    const glyphs = (await convert(source, route)).getPage(0).evaluateDisplayList().glyphs;
    for (const story of [glyphs.filter(g => g.baselineY > 730), glyphs.filter(g => g.baselineY < 70)]) {
      assert.equal(story.map(g => g.unicode).join(""), "H1Z");
      story.forEach((glyph, index) => paint(glyph, index < 2, true));
    }
  });
  it(`preserves tracking, scale, signed position, wrapping and story table placement (${route})`, async () => {
    const story = (outline: string) => `<w:p>${run("Before ")}${run("HH ".repeat(8), `<w:w w:val="150"/><w:spacing w:val="20"/><w:position w:val="-4"/>${outline}`)}${run("After")}</w:p><w:tbl><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"/></w:tcPr><w:p>${run("HH", outline)}</w:p></w:tc></w:tr></w:tbl>`;
    const actual = (await convert(document(story('<w:outline/>')), route)).getPage(0).evaluateDisplayList();
    const plain = (await convert(document(story("")), route)).getPage(0).evaluateDisplayList();
    const geometry = (g: PdfPlacedGlyph) => ({text: g.unicode, matrix: g.matrix, size: g.fontSize, font: g.fontName, width: g.advanceWidth});
    assert.deepEqual(actual.glyphs.map(geometry), plain.glyphs.map(geometry));
    for (const glyph of actual.glyphs) if (glyph.unicode.trim()) {
      assert.equal(glyph.renderMode ?? 0, glyph.unicode === "H" ? 2 : 0);
      if (glyph.unicode === "H") {
        assert.deepEqual(glyph.color, {r: 1, g: 1, b: 1});
        assert.equal(glyph.outline?.strokeWidth, 0.25, "scaling retains the quarter-point contour");
      }
    }
  });
  for (const kind of ["footnote", "endnote"]) it(`admits outline and direct off in accompanying ${kind}s (${route})`, async () => {
    const source = document(`<w:p>${run("HH", '<w:outline/>')}</w:p>`, "", run("H", '<w:outline/>') + run("Z", '<w:outline w:val="off"/>'), kind);
    const glyphs = (await convert(source, route)).getPage(0).evaluateDisplayList().glyphs;
    const ordinary = glyphs.find(g => g.unicode === "Z");
    assert.ok(ordinary, "note is preserved");
    paint(ordinary, false);
    const outlined = glyphs.filter(g => g.unicode === "H");
    assert.equal(outlined.length, 5);
    outlined.forEach(glyph => paint(glyph, true));
  });
}
for (const failure of ["output limit", "cancellation"] as const) it(`keeps story source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("HH", '<w:outline/>')}</w:p>`), previous = encode("existing PDF");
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
