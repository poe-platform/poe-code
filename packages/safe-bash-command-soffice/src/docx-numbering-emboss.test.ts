import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, type PdfDisplayList, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-numbering-emboss/metrics.json" with {type: "json"};

const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const scratch = new Set<unknown>(), createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); return entry; };
    fs.release = async (...args) => { scratch.delete(args[1]); return release(...args); };
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal(scratch.size, 0, "successful conversion releases scratch storage");
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: relief is C0C0C0,
// displaced +0.3pt right/down. Decorative glyphs have empty ActualText.
function paint(display: PdfDisplayList, targets: PdfPlacedGlyph[], color = 192) {
  const relief = display.glyphs.filter(g => g.actualText === "" && g.unicode.trim());
  assert.equal(display.paths.length, 0);
  assert.equal(relief.length, targets.length, "only embossed glyphs have a relief copy");
  for (const [index, shadow] of relief.entries()) {
    const path = {segments: shadow.outline!.segments, fillColor: shadow.color};
    const glyph = targets[index]!, foreground = glyph.outline!;
    assert.deepEqual(Object.values(path.fillColor!).map(value => Math.round(value * 255)), [color, color, color]);
    assert.equal(path.segments.length, foreground.segments.length);
    for (const [i, segment] of path.segments.entries()) {
      const original = foreground.segments[i]!;
      assert.equal(segment.kind, original.kind);
      for (const key of ["x", "x1", "x2", "y", "y1", "y2"] as const) {
        if (key in segment && key in original) {
          const value = (segment as unknown as Record<string, number>)[key]!;
          const expected = (original as unknown as Record<string, number>)[key]! + (key.startsWith("x") ? 0.3 : -0.3);
          assert.ok(Math.abs(value - expected) < 0.001, `${glyph.unicode}/${key}: ${value} != ${expected}`);
        }
      }
    }
    assert.ok(display.operations!.findIndex(op => op.value === shadow) < display.operations!.findIndex(op => op.value === glyph), "relief paints behind author text");
  }
}
for (const route of routes)
for (const suffix of ["space", "tab", "nothing"] as const)
for (const variant of route === "sync" || route === "file" ? ["emboss-1", "emboss-0", "none-omitted"] : ["emboss-1"])
it(`preserves supplied numbering emboss ${variant} ${suffix} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-numbering-emboss/label-effects-next-${variant}-${suffix}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  const glyphs = display.glyphs.filter(g => g.actualText !== "" && g.unicode.trim());
  assert.equal(glyphs.length, reference[suffix].length, "paint passes do not duplicate author text");
  for (const [index, glyph] of glyphs.entries()) {
    const expected = reference[suffix][index]!;
    assert.equal(glyph.unicode, expected.text);
    assert.equal(glyph.fontSize, expected.size);
    assert.equal(glyph.fontName.split("+").at(-1), expected.font.split("+").at(-1));
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.2, `${index} ${glyph.unicode}: ${glyph.matrix[4]} vs ${expected.x}`);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.05);
    assert.deepEqual(glyph.color, expected.size === 18 ? {r: 0, g: 0.4, b: 0.6} : {r: 0, g: 0, b: 0});
  }
  paint(display, variant === "emboss-1" ? glyphs.filter(g => g.fontSize === 18) : []);
});

const encode = (text: string) => new TextEncoder().encode(text);
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function numbered(properties: string, inherited = "", override = "", suffix = "space", family = "Arial", size = 18, color = "006699") {
  const level = (properties: string) => `<w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="H%1."/><w:suff w:val="${suffix}"/><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/><w:color w:val="${color}"/>${properties}</w:rPr></w:lvl>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${[1, 2].map(() => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:emboss w:val="0"/></w:rPr><w:t>body word word word word word word word</w:t></w:r><w:r><w:rPr><w:color w:val="006699"/><w:emboss/></w:rPr><w:t>Z</w:t></w:r></w:p>`).join("")}<w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="5600" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/numbering.xml": `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1">${level(properties)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override ? `<w:lvlOverride w:ilvl="0">${level(override)}</w:lvlOverride>` : ""}</w:num></w:numbering>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${inherited}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, text]) => [name, encode(text)])));
}
const enabled = '<w:emboss/>', disabled = '<w:emboss w:val="0"/>';
for (const route of ["sync", "file"] as const)
it(`inherits, overrides and resets emboss without styling the body (${route})`, async () => {
  const suffix = "nothing";
  const geometry = (g: PdfPlacedGlyph) => [g.unicode, g.matrix, g.fontSize, g.fontName, g.advanceWidth];
  const plain = (await convert(numbered("", "", "", suffix), route)).getPage(0).evaluateDisplayList().glyphs.filter(g => g.actualText !== "");
  for (const [direct, inherited, override, embossed] of [
    [enabled, "", "", true], ["", enabled, "", true],
    [disabled, enabled, "", false], ['<w:emboss w:val="false"/>', enabled, "", false],
    ['<w:emboss w:val="off"/>', enabled, "", false],
    [enabled, "", disabled, false], [disabled, "", enabled, true]
  ] as const) {
    const display = (await convert(numbered(direct, inherited, override, suffix), route)).getPage(0).evaluateDisplayList();
    const glyphs = display.glyphs.filter(g => g.actualText !== "");
    assert.deepEqual(glyphs.map(geometry), plain.map(geometry), "emboss preserves advances, wrapping and counter geometry");
    assert.equal(glyphs.filter(g => g.fontSize === 18 && g.unicode.trim()).map(g => g.unicode).join(""), "H9.H10.");
    assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 3, "items wrap");
    for (const glyph of glyphs.filter(g => g.unicode.trim()))
      assert.deepEqual(glyph.color, glyph.fontSize === 18 || glyph.unicode === "Z" ? {r: 0, g: 0.4, b: 0.6} : {r: 0, g: 0, b: 0});
    paint(display, glyphs.filter(g => g.unicode.trim() && (g.fontSize === 18 ? embossed : g.unicode === "Z")));
  }
});
for (const route of ["sync", "file"] as const)
for (const [family, face, size, color, rgb] of [
  ["Arial", "LiberationSans", 12, "006699", {r: 0, g: 0.4, b: 0.6}],
  ["Times New Roman", "LiberationSerif", 24, "CC0000", {r: 0.8, g: 0, b: 0}],
  ["Courier New", "LiberationMono", 18, "000000", {r: 1, g: 1, b: 1}],
  ["Arial", "LiberationSans", 18, "FFFFFF", {r: 1, g: 1, b: 1}]
] as const) it(`uses authored emboss font, size and color: ${family} ${size} (${route})`, async () => {
  const pdf = await convert(numbered(enabled, "", "", "space", family, size, color), route);
  const display = pdf.getPage(0).evaluateDisplayList();
  const labels = display.glyphs.filter(g => g.actualText !== "" && g.fontSize === size && g.unicode.trim());
  assert.equal(labels.map(g => g.unicode).join(""), "H9.H10.");
  for (const glyph of labels) {
    assert.equal(glyph.fontName.split("+").at(-1), face);
    assert.deepEqual(glyph.color, rgb);
  }
  const targets = display.glyphs.filter(g => g.actualText !== "" && g.unicode.trim() && (g.fontSize === size || g.unicode === "Z"));
  assert.equal(display.glyphs.filter(g => g.actualText === "" && g.unicode.trim()).length, targets.length);
  paint({...display, glyphs: display.glyphs.filter(g => g.actualText !== "" || g.fontSize === size)}, labels, color === "000000" || color === "FFFFFF" ? 0 : 192);
});
for (const route of ["sync", "file"] as const) it(`keeps unstyled text and counters unchanged (${route})`, async () => {
  const input = numbered(enabled), files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const args = ["--convert-to", "txt", "/doc.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const text = new TextDecoder().decode(route === "sync" ? files.get("/doc.txt")! : await readFuseFile(fs, "/doc.txt"));
    const control = numbered(disabled), controlFiles = new Map([["/doc.docx", control]]);
    await writeFuseFile(fs, "/doc.docx", control);
    const plain = route === "sync" ? runSofficeCliSync(args, controlFiles) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(plain.exitCode, 0);
    assert.equal(text, new TextDecoder().decode(route === "sync" ? controlFiles.get("/doc.txt")! : await readFuseFile(fs, "/doc.txt")));
    assert.equal(text.split("body word word word word word word wordZ").length, 3);
    assert.ok(text.endsWith("After\n"));
    assert.deepEqual(input, files.get("/doc.docx"));
  } finally { await fs.destroy(); }
});

for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps embossed labels bounded and output atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-numbering-emboss/label-effects-next-emboss-1-space.docx", import.meta.url)));
  const saved = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    let injected = false;
    if (failure === "storage failure" || failure === "cancel conversion") {
      const write = PagedStorage.prototype.write;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        if (new TextDecoder().decode(bytes).includes("/Artifact")) {
          await this.prepare();
          injected = true;
          if (failure === "storage failure") throw stopped;
          controller.abort(stopped);
        }
        return write.call(this, position, bytes);
      });
    }
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const args = ["--convert-to", "pdf", "/doc.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "storage failure") assert.equal((await operation()).exitCode, 1);
    else await assert.rejects(operation, error => failure.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === stopped);
    if (failure === "storage failure" || failure === "cancel conversion") {
      assert.ok(injected, "emboss paint was reached");
      assert.ok(created > 0, "spill storage was exercised");
    }
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});
