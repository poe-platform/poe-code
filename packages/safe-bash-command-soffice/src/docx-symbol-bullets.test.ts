import { createHash } from "node:crypto";
import { docxListSymbolFont } from "./docx-list-symbol-font.js";
import mapping from "./fixtures/docx-symbol-repertoire/mapping.json" with {type: "json"};
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import repertoire from "./fixtures/docx-symbol-repertoire/reference.json" with {type: "json"};
import { docxPdfFont } from "./docx-pdf-font.js";
import fallback from "./fixtures/docx-wingdings-fallback/reference.json" with {type: "json"};
import wingdingsMapping from "./fixtures/docx-symbol-bullets/wingdings-mapping.json" with {type: "json"};
import outlines from "./fixtures/docx-symbol-bullets/outlines.json" with {type: "json"};
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const modes = ["sync", "async", "command", "file"] as const;
async function convert(input: Uint8Array, mode: typeof modes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
  fs.write = async (...args) => { assert.ok(args[3].length <= 16384, "bounded backing writes"); return write(...args); };
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    const retained = mode === "file" || mode === "command";
    assert.deepEqual(retained ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), original);
    assert.deepEqual(input, original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. The existing list origin
// differs by 0.1pt; compare marker advances independently of that offset.
for (const mode of modes) for (const [name, marker, font, advance] of [
  ["wingdings-f0e0", "\uf0e0", "OpenSymbol", 16.50],
  ["wingdings-f0e8", "\uf0e8", "OpenSymbol", 16.50],
  ["wingdings-f0fb", "\uf0fb", "OpenSymbol", 13.00],
  ["wingdings-f0fd", "\uf0fd", "OpenSymbol", 15.60],
  ["symbol-bullet", "\uf0b7", "OpenSymbol", 10.05],
  ["wingdings-square", "\uf0a7", "OpenSymbol", 10.60],
  ["wingdings-box", "\uf06f", "OpenSymbol", 15.45],
  ["wingdings-check", "\uf0fc", "OpenSymbol", 14.60],
  ["unicode-bullet", "•", "LiberationSans", 6.90],
  ["courier-letter", "o", "LiberationMono", 13.20]
] as const) it(`preserves ${name} list identity and advance (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-symbol-bullets/${name.startsWith("wingdings-f0") ? "symbol-repertoire" : "symbol-bullets"}-next-${name}.docx`, import.meta.url)));
  const pdf = await convert(input, mode), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 3);
  for (const [index, line] of lines.entries()) {
    assert.equal(line.map(g => g.unicode).join(""), `${marker} Item ${index + 1}`);
    assert.equal(line[0]!.fontName, font);
    if (name in outlines) {
      const glyph = line[0]!;
      assert.ok(glyph.outline?.segments.length);
      const relative = glyph.outline.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
        [key, typeof value === "number" ? Math.round((value - (key.startsWith("x") ? glyph.matrix[4] : glyph.baselineY)) * 100000) / 100000 : value])));
      assert.deepEqual(relative, outlines[name as keyof typeof outlines]);
    }
    assert.ok(line.every(g => g.fontSize === 11));
    assert.ok(Math.abs(line[2]!.matrix[4] - line[0]!.matrix[4] - advance) < 0.06, `body advance ${line[2]!.matrix[4] - line[0]!.matrix[4]}`);
    assert.ok(line.slice(2).every(g => g.fontName === "LiberationSans"));
    assert.ok(Math.abs(line[0]!.baselineY - (709.7 - index * (name === "courier-letter" ? 25.6 : 24.5))) < 0.06);
  }
});

const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const face = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}"/>`;
const level = (marker: string, properties = "", suffix = "space", alignment = "left") =>
  `<w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="${marker}"/><w:suff w:val="${suffix}"/><w:lvlJc w:val="${alignment}"/><w:rPr>${properties}</w:rPr></w:lvl>`;
const paragraph = (text: string, properties = "", id = 1) => `<w:p><w:pPr><w:numPr><w:numId w:val="${id}"/></w:numPr>${properties}</w:pPr><w:r><w:rPr>${face("Arial")}<w:sz w:val="22"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
function document(body: string, definition: string, styles = "", override = "", section = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${body}${section}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr>${face("Arial")}<w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>${styles}</w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${definition}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0">${override}</w:lvlOverride></w:num></w:numbering>`)
  });
}
for (const mode of ["sync", "command"] as const) it(`inherits symbol marker fonts and sizes with level overrides (${mode})`, async () => {
  const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${face("Wingdings")}<w:sz w:val="32"/></w:rPr></w:style>` +
    '<w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style>' +
    `<w:style w:type="character" w:styleId="SymbolBase"><w:name w:val="SymbolBase"/><w:rPr>${face("Symbol")}</w:rPr></w:style>` +
    '<w:style w:type="character" w:styleId="SymbolChild"><w:name w:val="SymbolChild"/><w:basedOn w:val="SymbolBase"/></w:style>';
  const styled = '<w:pStyle w:val="Child"/>';
  const input = document(paragraph("Inherited", styled) + paragraph("Direct", `<w:rPr>${face("Wingdings")}<w:sz w:val="40"/></w:rPr>`) +
    paragraph("Override", styled, 2) + paragraph("Reset", styled), level("\uf0e8"), styles,
    level("\uf041", '<w:rStyle w:val="SymbolChild"/><w:sz w:val="24"/>'));
  const glyphs = (await convert(input, mode)).getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 4);
  for (const [index, size] of [16, 20, 12, 16].entries()) {
    const line = lines[index]!, marker = line[0]!;
    assert.equal(marker.unicode, index === 2 ? "\uf041" : "\uf0e8");
    assert.equal(marker.fontName, "OpenSymbol");
    assert.equal(marker.fontSize, size);
    assert.ok(Math.abs(line[2]!.matrix[4] - marker.matrix[4] - size * ((index === 2 ? 1572 : 2048) / 2048 + 0.5)) < 0.03);
    assert.ok(line.slice(2).every(g => g.fontName === "LiberationSans" && g.fontSize === 11));
  }
});

for (const [family, code, width] of [["Wingdings", "\uf044", 1836], ["Wingdings", "\uf06f", 1851], ["Wingdings", "\uf0fd", 1884], ["Symbol", "\uf041", 1572]] as const)
for (const mode of ["sync", "command"] as const) it(`uses actual ${family} advances for suffixes, alignment and wrapping (${mode})`, async () => {
  for (const [suffix, alignment, markerX, bodyX] of [
    ["space", "left", 50, 50 + 11 * (width / 2048 + 0.5)], ["nothing", "right", 50 - 11 * width / 2048, 50], ["space", "center", 50 - 11 * (width / 2048 + 0.5) / 2, 50 + 11 * (width / 2048 + 0.5) / 2], ["tab", "left", 50, 86]
  ] as const) {
    const section = '<w:sectPr><w:pgSz w:w="3000" w:h="6000"/><w:pgMar w:left="1000" w:right="1000" w:top="1000" w:bottom="1000"/></w:sectPr>';
    const input = document(paragraph("Body Body"), level(code, face(family), suffix, alignment), "", "", section);
    const glyphs = (await convert(input, mode)).getPage(0).evaluateDisplayList().glyphs;
    const marker = glyphs[0]!, body = glyphs.filter(g => g.unicode === "B");
    assert.equal(body.length, 2);
    assert.ok(Math.abs(marker.matrix[4] - (markerX + 0.1)) < 0.03, `${suffix}/${alignment} marker ${marker.matrix[4]}`);
    if (suffix === "tab") {
      assert.equal(body[0]!.matrix[4], 50.1);
      assert.ok(body[0]!.baselineY < marker.baselineY, "tab leaves too little room for the first word");
    } else assert.ok(Math.abs(body[0]!.matrix[4] - (bodyX + 0.1)) < 0.03, `${suffix}/${alignment} body ${body[0]!.matrix[4]}`);
    assert.ok(body[1]!.baselineY < marker.baselineY, "second word wraps");
    assert.equal(body[1]!.matrix[4], 50.1, "wrapped body resumes paragraph indent");
  }
});

for (const fixture of ["docx-symbol-repertoire/f0f2", "docx-symbol-bullets/symbol-repertoire-next-wingdings-f0e0", "docx-wingdings-fallback/f044"])
for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`symbol labels retain bounded storage and atomic output (${failure}, ${fixture})`, async t => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}.docx`, import.meta.url))), fs = createMemoryFuseFileSystem(), previous = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw stopped;
    return write.call(this, position, bytes);
  });
  const publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) { if (failure === "cancel publication") controller.abort(stopped); yield bytes; }
    })(), options);
    const operation = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 10} : {}}).execute({fs, cwd: "/", signal: controller.signal, command: "soffice", env: {},
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "none") { assert.equal((await operation()).exitCode, 0); assert.ok(reads > 0 && writes > 0); }
    else {
      if (failure === "storage") { assert.equal((await operation()).exitCode, 1); assert.equal(writes, 8); }
      else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const mode of modes) it(`does not guess unknown symbol fonts or borrow another font's cmap (${mode})`, async () => {
  for (const [family, marker] of [[undefined, "\uf044"], ["UnknownSymbol", "\uf044"], ["Arial", "\uf044"], [undefined, "\uf0b7"], ["UnknownSymbol", "\uf0a7"], ["Arial", "\ue000"], ["Symbol", "\uf080"], ["Symbol", "\uf0f0"], ["Symbol", "\uf100"], ["Wingdings", "\uf07f"], ["Wingdings", "\uf023"], ["Wingdings", "\uf100"]]) {
    const input = document(paragraph("Body"), level(marker!, family ? face(family) : ""));
    const previous = encode("previous PDF"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
    const args = ["--convert-to", "pdf", "/doc.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
    try {
      await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 1, `${family} ${marker}`);
      assert.deepEqual(files.get("/doc.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
      assert.deepEqual(files.get("/doc.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    } finally { await fs.destroy(); }
  }
});

for (const mode of ["sync", "command"] as const) for (const [code, reference] of Object.entries(repertoire))
it(`retains mapped Symbol ${code} outlines and advances (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-symbol-repertoire/${code}.docx`, import.meta.url)));
  const pdf = await convert(input, mode), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 3);
  for (const [index, line] of lines.entries()) {
    const marker = line[0]!;
    assert.equal(line.map(g => g.unicode).join(""), `${String.fromCodePoint(Number.parseInt(code, 16))} Item ${index + 1}`);
    assert.equal(marker.fontName, "OpenSymbol");
    assert.equal(marker.fontSize, 11);
    assert.ok(marker.outline?.segments.length);
    const relative = marker.outline.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
      [key, typeof value === "number" ? Math.round((value - (key.startsWith("x") ? marker.matrix[4] : marker.baselineY)) * 100000) / 100000 : value])));
    assert.deepEqual(relative, reference.outline);
    assert.ok(Math.abs(line[2]!.matrix[4] - marker.matrix[4] - reference.advance) < 0.06);
    assert.ok(Math.abs(marker.matrix[4] - 108.1) < 0.01);
    assert.ok(Math.abs(marker.baselineY - (709.7 - index * 24.5)) < 0.06);
  }
});

// Independent records from the canonical OpenSymbol 102.12 font and the pinned
// LibreOffice aAdobeSymbolTab (see docx-list-symbol-font.ts). Zero slots stay absent.
it("retains the entire Symbol mapping, original outlines and hmtx", () => {
  const font = docxListSymbolFont("Symbol");
  assert.equal(font.unitsPerEm, 2048);
  assert.equal(font.getAdvanceWidthUnits(font.getGlyphId(32)), 1024);
  for (const [source, target, advance, outline] of mapping) {
    assert.equal(typeof source, "number");
    const cp = source as number, gid = font.getGlyphId(cp);
    if (!target) { assert.equal(gid, 0); continue; }
    assert.ok(gid, `mapped U+${cp.toString(16)}`);
    assert.equal(font.getAdvanceWidthUnits(gid), advance);
    assert.equal(createHash("sha256").update(JSON.stringify(font.getGlyphOutline(cp))).digest("hex"), outline);
  }
  const wingdings = docxListSymbolFont("Wingdings");
  for (const cp of [0xf0a7, 0xf06f, 0xf0fc]) {
    assert.ok(font.getGlyphId(cp));
    assert.ok(wingdings.getGlyphId(cp));
    assert.notDeepEqual(font.getGlyphOutline(cp), wingdings.getGlyphOutline(cp));
  }
});

it("renders unlisted Symbol mappings alongside the same Wingdings code", async () => {
  for (const cp of [0xf042, 0xf062, 0xf0a7, 0xf0d2, 0xf0fe]) {
    const marker = String.fromCodePoint(cp);
    const input = document(paragraph("Symbol") + paragraph("Wingdings", "", 2),
      level(marker, face("Symbol")), "", level("\uf0a7", face("Wingdings")));
    const glyphs = (await convert(input, "sync")).getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    assert.equal(lines[0]!.map(g => g.unicode).join(""), `${marker} Symbol`);
    assert.equal(lines[1]!.map(g => g.unicode).join(""), "\uf0a7 Wingdings");
    assert.ok(lines.every(line => line[0]!.outline!.segments.length > 0));
    assert.ok(Math.abs(lines[0]![2]!.matrix[4] - lines[0]![0]!.matrix[4] -
      11 * (docxListSymbolFont("Symbol").getAdvanceWidth1000(cp) / 1000 + 0.5)) < 0.03);
  }
});

// Mapping recorded from LibreOffice fontcvt.cxx aWingDingsTab at
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1; advances from OpenSymbol
// SHA-256 f543e6e2d7275557a839a164941c0a86e5f2c3f2a0042bfc434c88c6dde9e140.
// null means the mapped glyph is absent from OpenSymbol; only the recorded
// DejaVu fallback repertoire is supported in that case.
it("retains every available Wingdings mapping and rejects absent glyphs", () => {
  const font = docxListSymbolFont("Wingdings");
  assert.equal(wingdingsMapping.length, 224);
  assert.equal(font.unitsPerEm, 2048);
  assert.equal(font.getAdvanceWidthUnits(font.getGlyphId(32)), 1024);
  for (const [index, {advance, outline}] of wingdingsMapping.entries()) {
    const cp = 0xf020 + index, character = String.fromCodePoint(cp);
    if (advance === null) {
      assert.equal(font.getGlyphId(cp), 0, character);
      const reference = fallback.find(record => record.code === cp);
      if (!reference) assert.throws(() => docxPdfFont(character, false, false, "Wingdings"), {code: "E_CAPABILITY"});
      else {
        const selected = docxPdfFont(character, false, false, "Wingdings");
        assert.ok(typeof selected !== "string");
        assert.equal(selected.unitsPerEm, reference.units);
        assert.equal(selected.getAdvanceWidthUnits(selected.getGlyphId(cp)), reference.advance);
        assert.equal(createHash("sha256").update(JSON.stringify(selected.getGlyphOutline(cp))).digest("hex"), reference.outline);
      }
    } else {
      assert.notEqual(font.getGlyphId(cp), 0, character);
      assert.equal(font.getAdvanceWidthUnits(font.getGlyphId(cp)), advance, character);
      assert.equal(docxPdfFont(character, false, false, "Wingdings"), font);
      assert.equal(createHash("sha256").update(JSON.stringify(font.getGlyphOutline(cp))).digest("hex"), outline, character);
    }
  }
});

it("keeps the same private-use code distinct in Wingdings and Symbol", () => {
  const symbol = docxListSymbolFont("Symbol"), wingdings = docxListSymbolFont("Wingdings");
  assert.notDeepEqual(wingdings.getGlyphOutline(0xf0b7), symbol.getGlyphOutline(0xf0b7));
  assert.equal(wingdings.getAdvanceWidthUnits(wingdings.getGlyphId(0xf0b7)), 2048);
  assert.equal(symbol.getAdvanceWidthUnits(symbol.getGlyphId(0xf0b7)), 843);
});

// Representative entries outside the reported arrows/crosses exercise early,
// middle and late cmap ranges, plus the same-code Symbol family control.
it("renders additional mapped Wingdings entries through the command", async () => {
  for (const cp of [0xf020, 0xf021, 0xf03d, 0xf052, 0xf06c, 0xf0b7, 0xf0fe]) {
    const marker = String.fromCodePoint(cp);
    const input = document(paragraph("Wingdings") + paragraph("Symbol", "", 2),
      level(marker, face("Wingdings")), "", level("\uf0b7", face("Symbol")));
    const glyphs = (await convert(input, "command")).getPage(0).evaluateDisplayList().glyphs;
    const first = glyphs[0]!, second = glyphs.find(g => g.baselineY !== first.baselineY)!;
    assert.equal(first.unicode, marker);
    assert.equal(glyphs[1]!.unicode, " ", "suffix space keeps its own extraction code");
    // The pinned map sends F0B7 to OpenSymbol E47F, an authored blank
    // glyph with a full-em advance, distinct from Symbol’s round bullet.
    if (cp === 0xf020 || cp === 0xf0b7) assert.equal(first.outline?.segments.length, 0);
    else assert.ok(first.outline?.segments.length);
    assert.equal(second.unicode, "\uf0b7");
    assert.ok(second.outline?.segments.length);
    assert.equal(first.fontName, "OpenSymbol");
    assert.equal(second.fontName, "OpenSymbol");
    const advance = wingdingsMapping[cp - 0xf020]!.advance!;
    assert.ok(Math.abs(glyphs[2]!.matrix[4] - first.matrix[4] - 11 * (advance / 2048 + 0.5)) < 0.06);
  }
});

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2 PDFs, source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Outline and hmtx records
// retain DejaVu Sans 2.37's mapped Unicode glyphs, including the PDF's
// simplification of degenerate curves.
for (const mode of modes) for (const reference of mode === "sync" || mode === "command" ? fallback : fallback.slice(0, 1))
it(`retains DejaVu Wingdings fallback ${reference.code.toString(16)} (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-wingdings-fallback/${reference.code.toString(16)}.docx`, import.meta.url)));
  const pdf = await convert(input, mode), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 3);
  for (const [index, line] of lines.entries()) {
    const marker = line[0]!, expected = reference.lines[index]!;
    assert.equal(line.map(g => g.unicode).join(""), expected.text);
    assert.equal(marker.fontName, "DejaVuSans");
    assert.ok(line.every(g => g.fontSize === 11));
    assert.ok(line.slice(2).every(g => g.fontName === "LiberationSans"));
    assert.ok(marker.outline?.segments.length);
    const relative = marker.outline.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
      [key, typeof value === "number" ? Math.round((value - (key.startsWith("x") ? marker.matrix[4] : marker.baselineY)) * 100000) / 100000 : value])));
    assert.equal(createHash("sha256").update(JSON.stringify(relative)).digest("hex"), reference.renderedOutline);
    assert.ok(Math.abs(marker.baselineY - expected.baselineY) < 0.06);
    // Existing list origins differ by 0.1pt; compare the body advance separately.
    assert.ok(Math.abs(marker.matrix[4] - expected.markerX) < 0.01);
    assert.ok(Math.abs(line[2]!.matrix[4] - marker.matrix[4] - (expected.bodyX - expected.markerX)) < 0.06);
  }
});

for (const mode of ["sync", "command"] as const) it(`keeps fallback labels distinct with inherited fonts and mixed sizes (${mode})`, async () => {
  const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${face("Wingdings")}<w:sz w:val="32"/></w:rPr></w:style>` +
    '<w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style>';
  const input = document(paragraph("Inherited", '<w:pStyle w:val="Child"/>') +
    paragraph("Direct", `<w:rPr>${face("Wingdings")}<w:sz w:val="40"/></w:rPr>`) + paragraph("Symbol", "", 2),
    level("\uf044"), styles, level("\uf044", face("Symbol")));
  const glyphs = (await convert(input, mode)).getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 3);
  const fallbackFont = docxPdfFont("\uf044", false, false, "Wingdings");
  assert.ok(typeof fallbackFont !== "string");
  for (const [index, size] of [16, 20, 11].entries()) {
    const marker = lines[index]![0]!;
    assert.equal(marker.unicode, "\uf044");
    assert.equal(marker.fontSize, size);
    assert.equal(marker.fontName, index === 2 ? "OpenSymbol" : "DejaVuSans");
    const selected = index === 2 ? docxListSymbolFont("Symbol") : fallbackFont;
    assert.ok(Math.abs(lines[index]![2]!.matrix[4] - marker.matrix[4] -
      size * (selected.getAdvanceWidth1000(0xf044) / 1000 + 0.5)) < 0.03);
    assert.ok(lines[index]!.slice(2).every(g => g.fontName === "LiberationSans" && g.fontSize === 11));
  }
  assert.notDeepEqual(docxListSymbolFont("Symbol").getGlyphOutline(0xf044), fallbackFont.getGlyphOutline(0xf044));
});

it("preserves distinct authored labels when two Wingdings codes share a fallback outline", async () => {
  const input = document(paragraph("First") + paragraph("Second", "", 2),
    level("\uf047", face("Wingdings")), "", level("\uf048", face("Wingdings")));
  const glyphs = (await convert(input, "command")).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.filter(g => g.fontName === "DejaVuSans").map(g => g.unicode), ["\uf047", "\uf048"]);
});
