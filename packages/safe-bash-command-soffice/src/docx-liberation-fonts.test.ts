import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxRunFont} from "./docx-run-font.js";
import reference from "./fixtures/docx-liberation-fonts/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
const styles = ["regular", "bold", "italic", "bolditalic"] as const;
function document(family: string, style: string, size = 24, color = "000000", lines = 1) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/><w:color w:val="${color}"/>${style.includes("bold") ? "<w:b/>" : ""}${style.includes("italic") ? "<w:i/>" : ""}</w:rPr>${Array(lines).fill("<w:t>HiMm0123</w:t>").join("<w:br/>")}</w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
  } finally {await fs.destroy();}
}

// Recorded from the supplied @matbee/libreoffice-converter 2.7.2 WASM PDFs.
// Hash every outline segment relative to its glyph origin at 0.00001pt precision;
// this checks the embedded shapes independently of font/subset names.
for (const route of ["command", "sync", "file", "async"] as const)
for (const family of route === "command" || route === "sync" ? ["Liberation Serif", "Times New Roman", "Liberation Sans", "Arial", "Liberation Mono", "Courier New"] : ["Liberation Serif", "Liberation Sans"])
for (const style of styles) test(`${family} ${style} matches WASM glyphs and geometry (${route})`, async () => {
  const pdf = await convert(document(family, style), route);
  assert.equal(pdf.pageCount, 1);
  const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n");
  assert.equal(text.trim(), "HiMm0123");
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const expected = reference[`${family === "Liberation Mono" || family === "Courier New" ? "mono" : family === "Liberation Sans" || family === "Arial" ? "sans" : "serif"}-${style}`];
  assert.equal(glyphs.length, expected.length);
  for (const [index, glyph] of glyphs.entries()) {
    const sample = expected[index]!;
    assert.equal(glyph.unicode, sample.text);
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    for (const [actual, wanted] of [[glyph.matrix[4], sample.x], [glyph.baselineY, sample.y]])
      assert.ok(Math.abs(actual! - wanted!) < 0.00001, `${sample.text}: ${actual}, expected ${wanted}`);
    assert.ok(glyph.outline, "embedded glyph outline");
    const outline = glyph.outline.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
      [key, typeof value === "number" ? Math.round((value - glyph.matrix[key.startsWith("x") ? 4 : 5] + 1e-9) * 1e5) / 1e5 : value])));
    assert.equal(createHash("sha256").update(JSON.stringify(outline)).digest("hex"), sample.outline, `${sample.text}: embedded shape`);
  }
});

for (const [family, alias] of [["Liberation Serif", "Times New Roman"], ["Liberation Sans", "Arial"]] as const)
for (const route of ["command", "sync"] as const) test(`${family} preserves colored, resized multiline styles (${route})`, async () => {
  for (const style of styles) {
    const actual = await convert(document(family, style, 18, "CC0000", 2), route);
    const control = await convert(document(alias, style, 18, "CC0000", 2), route);
    const glyphs = actual.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs, control.getPage(0).evaluateDisplayList().glyphs);
    assert.equal(glyphs.length, 16);
    assert.ok(glyphs[0]!.baselineY > glyphs[8]!.baselineY);
    for (const glyph of glyphs) {
      assert.equal(glyph.fontSize, 18);
      assert.deepEqual(glyph.color, {r: 0.8, g: 0, b: 0});
    }
  }
});

for (const family of ["Liberation Serif", "Liberation Sans"])
for (const failure of ["output limit", "cancel publication"] as const) test(`${family} output stays atomic on ${failure}`, async () => {
  const input = document(family, "bolditalic"), fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
  const controller = new AbortController(), cancelled = new Error("cancel font publication"), scratch = new Set<unknown>();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
    fs.createAnonymous = async (...parameters) => {const entry = await createAnonymous(...parameters); scratch.add(entry.fh); return entry;};
    fs.release = async (...parameters) => {scratch.delete(parameters[1]); return release(...parameters);};
    if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) => {
      const source = (async function* () {for await (const bytes of chunks) {controller.abort(cancelled); yield bytes;}})();
      return publish(parent, name, source, options);
    };
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? /limit/i : (error: unknown) => error === cancelled);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

test("Liberation aliases preserve intentional Base14 selectors", () => {
  assert.equal(docxRunFont(" LIBERATION SERIF ", "Times New Roman"), "Times New Roman");
  assert.equal(docxRunFont(" LIBERATION SANS ", "Arial"), "Arial");
  assert.equal(docxRunFont("Helvetica", "Helvetica"), "Helvetica");
  assert.equal(docxRunFont("Times", "Times-Roman"), "Times-Roman");
});
