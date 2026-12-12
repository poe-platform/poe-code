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

for (const route of ["command", "file", "async", "sync"] as const)
for (const variant of ["plain", "direct", "off", "inherited", "reset", "small"]) {
  it(`preserves table outline ${variant} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-outline/outline-context-next-table-${variant}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    // Recorded LibreOffice WASM 24.8.8 table geometry; retain the existing
    // sub-point horizontal metric difference without relaxing contour paint.
    assert.ok(Math.abs(glyphs[7]!.matrix[4] - 128.8) < 0.11);
    // The buffered route retains its separately tracked table/paragraph pitch.
    assert.equal(glyphs[7]!.baselineY, (variant === "small" ? 708.75 : 697.45) - (route === "sync" ? 11 : 0));
    assert.ok(Math.abs(glyphs[18]!.baselineY - ((variant === "small" ? 682.9 : 669.1) - (route === "sync" ? 14 : 0))) < 0.002);
    const target = glyphs.filter(glyph => glyph.unicode === "H");
    assert.equal(target.length, 4);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before HH HH AfterSecond body paragraph.");
    for (const [index, glyph] of glyphs.entries()) {
      paint(glyph, !["plain", "off", "reset"].includes(variant) && index >= 7 && index < 12);
      if (glyph.unicode === "H") assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
    }
  });
}

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function document(body: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${styles}</w:styles>`)
  });
}
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

for (const failure of ["output limit", "cancellation"] as const) it(`keeps outlined source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:tbl><w:tr><w:tc><w:p>${run("HAMBURG", '<w:outline/>')}</w:p></w:tc></w:tr></w:tbl>`), previous = encode("existing PDF");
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


for (const position of [-4, 4]) it(`keeps table outline geometry with spacing, scale and position ${position}`, async () => {
  const body = (outline: string) => `<w:p>${run("Before")}</w:p><w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p>${run("HH HH HH HH HH HH", `<w:sz w:val="48"/><w:color w:val="CC0000"/><w:position w:val="${position}"/><w:spacing w:val="20"/><w:w w:val="150"/><w:u w:val="single"/><w:highlight w:val="yellow"/>${outline}`)}${run(" After")}</w:p></w:tc></w:tr><w:tr><w:tc><w:p>${run("Next row")}</w:p></w:tc></w:tr></w:tbl><w:p>${run("After table")}</w:p>`;
  const actual = (await convert(document(body("<w:outline/>")), "command")).getPage(0).evaluateDisplayList();
  const plain = (await convert(document(body("")), "command")).getPage(0).evaluateDisplayList();
  const geometry = (glyph: PdfPlacedGlyph) => ({text: glyph.unicode, matrix: glyph.matrix, size: glyph.fontSize, font: glyph.fontName, width: glyph.advanceWidth});
  assert.deepEqual(actual.glyphs.map(geometry), plain.glyphs.map(geometry));
  for (const glyph of actual.glyphs) if (glyph.unicode.trim()) paint(glyph, glyph.unicode === "H", true);
  const paths = (list: typeof actual.paths) => list.map(path => ({...path, strokeWidth: path.strokeColor ? path.strokeWidth : 0}));
  assert.deepEqual(paths(actual.paths), paths(plain.paths));
});

for (const route of ["command", "sync"] as const) it(`preserves foreground contours and ordinary neighbors (${route})`, async () => {
  const input = document(`<w:tbl><w:tr><w:tc><w:p>${run("HH", '<w:outline/><w:color w:val="CC0000"/><w:spacing w:val="20"/>')}${run("After")}</w:p></w:tc></w:tr></w:tbl>`);
  const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "HHAfter");
  glyphs.forEach(glyph => paint(glyph, glyph.unicode === "H", true));
});

for (const kind of ["footnote", "endnote"] as const)
for (const value of ["1", "0"])
for (const route of ["command", "sync"] as const) it(`admits ${kind} outline=${value} alongside outlined tables (${route})`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:tbl><w:tr><w:tc><w:p>${run("HH", "<w:outline/>")}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run("Note", `<w:outline w:val="${value}"/>`)}</w:p></w:${kind}></w:${kind}s>`)
  });
  const pdf = await convert(input, route);
  assert.ok(pdf.extractText().includes("Note"));
  const target = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode === "H");
  assert.equal(target.length, 2);
  target.forEach(glyph => paint(glyph, true));
});
