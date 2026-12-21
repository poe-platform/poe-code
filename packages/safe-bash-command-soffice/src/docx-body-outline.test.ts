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
// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2): white fill,
// foreground-colored 0.25pt contours, PDF mode 2, one authored glyph sequence.
for (const route of ["command", "file", "async", "sync"] as const)
for (const variant of route === "file" || route === "async" ? ["direct"] : ["plain", "direct", "off", "inherited", "reset", "times", "mono", "small", "red"]) {
  it(`preserves supplied body outline ${variant} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-outline/run-effects-next-body-outline-${variant}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    assert.equal(text, "Before HAMBURG AfterSecond body paragraph.");
    const outlined = !["plain", "off", "reset"].includes(variant);
    for (const [index, glyph] of glyphs.entries()) paint(glyph, outlined && index >= 7 && index < 14, variant === "red");
    const target = glyphs.slice(7, 14);
    for (const glyph of target) {
      assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
      assert.equal(glyph.fontName.replaceAll("-", ""), variant === "times" ? "LiberationSerif" : variant === "mono" ? "LiberationMono" : "LiberationSans");
      assert.equal(glyph.baselineY, glyphs[0]!.baselineY);
    }
    assert.ok(Math.abs(target[0]!.matrix[4] - 128.8) < 0.05);
    assert.ok(Math.abs(glyphs[20]!.matrix[4] - 90.1) < 0.001);
  });
}

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function document(body: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${styles}</w:styles>`)
  });
}
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:color w:val="000000"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
for (const route of ["command", "sync"] as const) {
  for (const source of ["defaults", "paragraph", "character", "toggle", "reset"] as const) it(`resolves outline ${source} and direct resets (${route})`, async () => {
    const styles = `<w:docDefaults><w:rPrDefault><w:rPr>${source === "defaults" ? '<w:outline/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Paragraph"><w:rPr>${source === "paragraph" ? '<w:outline/>' : ""}</w:rPr></w:style>
      <w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:outline/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/><w:rPr>${source === "toggle" ? '<w:outline/>' : ""}</w:rPr></w:style>`;
    const pdf = await convert(document(`<w:p><w:pPr><w:pStyle w:val="Paragraph"/></w:pPr>${run("X", ["character", "toggle", "reset"].includes(source) ? '<w:rStyle w:val="Child"/>' + (source === "reset" ? '<w:outline w:val="0"/>' : "") : "")}${["0", "false", "off"].map(value => run("Z", `<w:outline w:val="${value}"/>`)).join("")}</w:p>`, styles), route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "XZZZ");
    glyphs.forEach((glyph, index) => paint(glyph, index === 0 && source !== "reset"));
  });
  it(`preserves wrapping, glyph geometry and ordinary following runs (${route})`, async () => {
    const body = (outline: string) => `<w:p>${run("Before ")}${run("HAMBURG ".repeat(6), `<w:sz w:val="48"/><w:w w:val="150"/><w:spacing w:val="20"/>${outline}`)}${run("After")}</w:p><w:p>${run("Next")}</w:p>`;
    const actual = await convert(document(body('<w:outline/>')), route), plain = await convert(document(body("")), route);
    assert.equal(actual.pageCount, plain.pageCount);
    for (let page = 0; page < actual.pageCount; page++) {
      const glyphs = actual.getPage(page).evaluateDisplayList().glyphs, control = plain.getPage(page).evaluateDisplayList().glyphs;
      const geometry = (glyph: PdfPlacedGlyph) => ({text: glyph.unicode, matrix: glyph.matrix, size: glyph.fontSize, font: glyph.fontName, width: glyph.advanceWidth});
      assert.deepEqual(glyphs.map(geometry), control.map(geometry));
      for (const glyph of glyphs) if (glyph.unicode.trim()) paint(glyph, "HAMBURG".includes(glyph.unicode) && Math.abs(glyph.fontSize / glyph.matrix[0] - 24) < 0.001);
    }
  });
}
for (const failure of ["output limit", "cancellation"] as const) it(`keeps outlined source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("HAMBURG", '<w:outline/>')}</w:p>`), previous = encode("existing PDF");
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

it("keeps outlined shaped body text beside ordinary text and decorations", async () => {
  const body = (outline: string) => `<w:p><w:pPr><w:bidi/></w:pPr>${run("Before ")}${run("HAMBURG", `<w:sz w:val="48"/><w:highlight w:val="yellow"/><w:u w:val="single"/>${outline}`)}${run(" After")}</w:p>`;
  const actual = (await convert(document(body('<w:outline/>')), "command")).getPage(0).evaluateDisplayList();
  const plain = (await convert(document(body("")), "command")).getPage(0).evaluateDisplayList();
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), plain.glyphs.map(g => g.unicode).join(""));
  assert.equal(actual.glyphs.length, "Before HAMBURG After".length);
  actual.glyphs.forEach((glyph, index) => {
    paint(glyph, glyph.fontSize === 24);
    assert.deepEqual(glyph.matrix, plain.glyphs[index]!.matrix);
  });
  const paints = (paths: typeof actual.paths) => paths.map(path => ({...path, strokeWidth: path.strokeColor ? path.strokeWidth : 0}));
  assert.deepEqual(paints(actual.paths), paints(plain.paths), "highlight and underline paint retain their own colors");
});
