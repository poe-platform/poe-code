import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxScript, rtfSuperscript} from "./docx-font-height.js";

function fixture(family: string, size: number, superscript: boolean, properties = "") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const runs = [..."ABC"].map(text => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>${properties}${superscript && text === "B" ? '<w:vertAlign w:val="superscript"/>' : ""}</w:rPr><w:t>${text}</w:t></w:r>`).join("");
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body><w:p>${runs}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>`)
  });
}

async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    if (route === "command") assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).extractText().trim(), "ABC");
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.0001, `${actual}, expected ${expected}`);
}

// Recorded Matbee converter 2.7.2 / LibreOffice WASM 24.8.8.0.0 geometry.
// Plain Calibri and plain/superscript Arial controls retain their original origins.
const samples = [
  ["Calibri", 12, false, [90.1, 97.036, 103.552], 83.65, 0],
  ["Calibri", 12, true, [90.1, 97.05, 100.85], 83.65, -4.8],
  ["Calibri", 24, false, [90.1, 103.972, 117.004], 95.3, 0],
  ["Calibri", 24, true, [90.1, 104, 111.55], 95.3, -9.85],
  ["Arial", 12, false, [90.1, 98.092, 106.084], 83.25, 0],
  ["Arial", 12, true, [90.1, 98.1, 102.75], 83.25, -4.75],
  ["Arial", 24, false, [90.1, 106.084, 122.068], 94.55, 0],
  ["Arial", 24, true, [90.1, 106.1, 115.35], 94.55, -9.45]
] as const;
for (const route of ["command", "sync"] as const) for (const [family, size, superscript, x, y, drop] of samples)
it(`matches ${family} ${size}pt automatic superscript=${superscript} (${route})`, async () => {
  const actual = await convert(fixture(family, size, superscript), route);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABC");
  assert.equal(actual.paths.length, 0);
  for (const [index, glyph] of actual.glyphs.entries()) {
    const script = superscript && glyph.unicode === "B";
    close(glyph.matrix[4], x[index]!);
    close(792 - glyph.baselineY, y + (script ? drop : 0));
    assert.equal(glyph.fontSize, script ? size === 12 ? 7 : 13.9 : size);
    assert.equal(glyph.fontName, family === "Calibri" ? "Carlito-Regular" : "LiberationSans");
  }
});

// All four bundled Carlito faces carry Writer's ascent/leading in OS/2
// (1536/452 over 2048); RTF keeps its original font tables.
for (const [bold, italic, style] of [[false, false, "Regular"], [true, false, "Bold"], [false, true, "Italic"], [true, true, "BoldItalic"]] as const)
it(`uses selected Carlito ${style} ascent and leading for Word superscript`, async () => {
  for (const [size, painted, layoutSize, rise] of [[12, 7, 6.95, 4.8], [24, 13.9, 13.9, 9.85]] as const) {
    const script = docxScript(size, "superscript", bold, italic, "Carlito");
    assert.equal(script.size, painted);
    assert.equal(script.layoutSize, layoutSize);
    close(script.baselineRise, rise);
    assert.deepEqual(docxScript(size, undefined, bold, italic, "Carlito"), {size, layoutSize: size, baselineRise: 0});
  }
  const properties = (bold ? "<w:b/>" : "") + (italic ? "<w:i/>" : "");
  const plain = await convert(fixture("Carlito", 24, false, properties), "command");
  const raised = await convert(fixture("Carlito", 24, true, properties), "command");
  assert.equal(raised.glyphs.map(g => g.unicode).join(""), "ABC");
  for (const [index, glyph] of raised.glyphs.entries()) {
    assert.equal(glyph.fontName, `Carlito-${style}`);
    assert.equal(glyph.fontSize, index === 1 ? 13.9 : 24);
    close(glyph.baselineY, plain.glyphs[index]!.baselineY + (index === 1 ? 9.85 : 0));
  }
  close(rtfSuperscript(12, bold, italic, "Carlito").baselineRise, 4.8);
  close(rtfSuperscript(24, bold, italic, "Carlito").baselineRise, 9.7);
});

for (const failure of ["limit", "cancel", "storage"] as const)
it(`keeps Carlito superscript source and previous output atomic on ${failure}`, async t => {
  const input = fixture("Calibri", 12, true), fs = createMemoryFuseFileSystem();
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("Carlito")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
      limits: failure === "limit" ? {maxOutputBytes: 1000} : {}
    });
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
