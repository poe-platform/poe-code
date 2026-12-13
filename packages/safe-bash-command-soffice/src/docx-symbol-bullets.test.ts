import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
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
  ["symbol-bullet", "\uf0b7", "OpenSymbol", 10.05],
  ["wingdings-square", "\uf0a7", "OpenSymbol", 10.60],
  ["wingdings-box", "\uf06f", "OpenSymbol", 15.45],
  ["wingdings-check", "\uf0fc", "OpenSymbol", 14.60],
  ["unicode-bullet", "•", "LiberationSans", 6.90],
  ["courier-letter", "o", "LiberationMono", 13.20]
] as const) it(`preserves ${name} list identity and advance (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-symbol-bullets/symbol-bullets-next-${name}.docx`, import.meta.url)));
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
for (const mode of modes) it(`inherits symbol marker fonts and sizes with level overrides (${mode})`, async () => {
  const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:rPr>${face("Wingdings")}<w:sz w:val="32"/></w:rPr></w:style>` +
    '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>' +
    `<w:style w:type="character" w:styleId="SymbolBase"><w:rPr>${face("Symbol")}</w:rPr></w:style>` +
    '<w:style w:type="character" w:styleId="SymbolChild"><w:basedOn w:val="SymbolBase"/></w:style>';
  const styled = '<w:pStyle w:val="Child"/>';
  const input = document(paragraph("Inherited", styled) + paragraph("Direct", `<w:rPr>${face("Wingdings")}<w:sz w:val="40"/></w:rPr>`) +
    paragraph("Override", styled, 2) + paragraph("Reset", styled), level("\uf0a7"), styles,
    level("\uf0b7", '<w:rStyle w:val="SymbolChild"/><w:sz w:val="24"/>'));
  const glyphs = (await convert(input, mode)).getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 4);
  for (const [index, size] of [16, 20, 12, 16].entries()) {
    const line = lines[index]!, marker = line[0]!;
    assert.equal(marker.unicode, index === 2 ? "\uf0b7" : "\uf0a7");
    assert.equal(marker.fontName, "OpenSymbol");
    assert.equal(marker.fontSize, size);
    assert.ok(Math.abs(line[2]!.matrix[4] - marker.matrix[4] - size * ((index === 2 ? 843 : 946) / 2048 + 0.5)) < 0.03);
    assert.ok(line.slice(2).every(g => g.fontName === "LiberationSans" && g.fontSize === 11));
  }
});

for (const mode of modes) it(`uses actual symbol advances for suffixes, alignment and wrapping (${mode})`, async () => {
  for (const [suffix, alignment, markerX, bodyX] of [
    ["space", "left", 50, 65.44], ["nothing", "right", 40.06, 50], ["space", "center", 42.28, 57.72], ["tab", "left", 50, 86]
  ] as const) {
    const section = '<w:sectPr><w:pgSz w:w="3000" w:h="6000"/><w:pgMar w:left="1000" w:right="1000" w:top="1000" w:bottom="1000"/></w:sectPr>';
    const input = document(paragraph("Body Body"), level("\uf06f", face("Wingdings"), suffix, alignment), "", "", section);
    const glyphs = (await convert(input, mode)).getPage(0).evaluateDisplayList().glyphs;
    const marker = glyphs[0]!, body = glyphs.filter(g => g.unicode === "B");
    assert.equal(body.length, 2);
    assert.ok(Math.abs(marker.matrix[4] - markerX) < 0.03, `${suffix}/${alignment} marker ${marker.matrix[4]}`);
    if (suffix === "tab") {
      assert.equal(body[0]!.matrix[4], 50);
      assert.ok(body[0]!.baselineY < marker.baselineY, "tab leaves too little room for the first word");
    } else assert.ok(Math.abs(body[0]!.matrix[4] - bodyX) < 0.03, `${suffix}/${alignment} body ${body[0]!.matrix[4]}`);
    assert.ok(body[1]!.baselineY < marker.baselineY, "second word wraps");
    assert.equal(body[1]!.matrix[4], 50, "wrapped body resumes paragraph indent");
  }
});

for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`symbol labels retain bounded storage and atomic output (${failure})`, async t => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-symbol-bullets/symbol-bullets-next-wingdings-box.docx`, import.meta.url))), fs = createMemoryFuseFileSystem(), previous = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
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
  for (const [family, marker] of [[undefined, "\uf0b7"], ["UnknownSymbol", "\uf0a7"], ["Arial", "\ue000"], ["Symbol", "\uf0a7"], ["Wingdings", "\uf0b7"]]) {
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
