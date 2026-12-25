import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, type PdfDisplayList, type PdfEvaluatedPath, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-numbering-shadow/metrics.json" with {type: "json"};

const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: black label shadow at
// (+0.8, -0.8) PDF points for 18pt Arial. Its swfont.cxx also mistakenly
// sets 50% width for shadowed labels; use OMITTED controls for geometry.
// Our shadow is decorative, so extracted author text appears only once.
function shadowPaint(display: PdfDisplayList) {
  return {
    glyphs: display.glyphs.filter(g => g.actualText !== ""),
    paths: display.operations!.flatMap<Pick<PdfEvaluatedPath, "segments" | "fillColor">>(op => op.kind === "path" ? [op.value] : op.kind === "glyph" && op.value.actualText === "" && op.value.unicode.trim()
      ? [{segments: op.value.outline!.segments, fillColor: op.value.color}] : [])
  };
}
function shadowContour(path: Pick<PdfEvaluatedPath, "segments" | "fillColor">, glyph: PdfPlacedGlyph, offset: number, color: number) {
  assert.deepEqual(Object.values(path.fillColor!).map(value => Math.round(value * 255)), [color, color, color]);
  const foreground = glyph.outline!;
  assert.equal(path.segments.length, foreground.segments.length);
  for (const [index, segment] of path.segments.entries()) {
    const original = foreground.segments[index]!;
    assert.equal(segment.kind, original.kind);
    for (const key of ["x", "x1", "x2", "y", "y1", "y2"] as const) {
      if (key in segment && key in original) {
        const value = (segment as unknown as Record<string, number>)[key]!;
        const expected = (original as unknown as Record<string, number>)[key]! + (key.startsWith("x") ? offset : -offset);
        assert.ok(Math.abs(value - expected) < 0.001, `${index}/${key}: ${value} != ${expected}`);
      }
    }
  }
}
for (const route of routes)
for (const suffix of ["space", "tab", "nothing"] as const)
for (const variant of route === "sync" || route === "file" ? ["shadow-1", "shadow-0", "none-omitted"] : ["shadow-1"])
it(`preserves supplied numbering shadow ${variant} ${suffix} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-numbering-shadow/label-effects-next-${variant}-${suffix}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const {glyphs: all, paths} = shadowPaint(pdf.getPage(0).evaluateDisplayList());
  const glyphs = all.filter(g => g.unicode.trim());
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
  const labels = glyphs.filter(g => g.fontSize === 18);
  assert.equal(paths.length, variant === "shadow-1" ? labels.length : 0);
  for (const [index, path] of paths.entries()) shadowContour(path, labels[index]!, 0.8, 0);
});

const encode = (text: string) => new TextEncoder().encode(text);
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function numbered(properties: string, inherited = "", override = "", suffix = "space", family = "Arial", size = 18, color = "006699") {
  const level = (properties: string) => `<w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="H%1."/><w:suff w:val="${suffix}"/><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/><w:color w:val="${color}"/>${properties}</w:rPr></w:lvl>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${[1, 2].map(() => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:shadow w:val="0"/></w:rPr><w:t>body word word word word word word word</w:t></w:r><w:r><w:rPr><w:shadow/></w:rPr><w:t>Z</w:t></w:r></w:p>`).join("")}<w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="5600" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/numbering.xml": `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1">${level(properties)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override ? `<w:lvlOverride w:ilvl="0">${level(override)}</w:lvlOverride>` : ""}</w:num></w:numbering>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${inherited}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, text]) => [name, encode(text)])));
}
const enabled = '<w:shadow/>', disabled = '<w:shadow w:val="0"/>';
for (const route of ["sync", "file"] as const)
for (const suffix of ["space", "tab", "nothing"])
it(`inherits, overrides and resets shadow without styling the body: ${suffix} (${route})`, async () => {
  const geometry = (g: PdfPlacedGlyph) => [g.unicode, g.matrix, g.fontSize, g.fontName, g.advanceWidth];
  const plain = (await convert(numbered("", "", "", suffix), route)).getPage(0).evaluateDisplayList().glyphs.filter(g => g.actualText !== "");
  for (const [direct, inherited, override, shadowed] of [
    [enabled, "", "", true], ["", enabled, "", true],
    [disabled, enabled, "", false], ['<w:shadow w:val="false"/>', enabled, "", false],
    ['<w:shadow w:val="off"/>', enabled, "", false],
    [enabled, "", disabled, false], [disabled, "", enabled, true]
  ] as const) {
    const {glyphs, paths} = shadowPaint((await convert(numbered(direct, inherited, override, suffix), route)).getPage(0).evaluateDisplayList());
    assert.deepEqual(glyphs.map(geometry), plain.map(geometry), "shadow preserves advances, wrapping and counter geometry");
    assert.equal(glyphs.filter(g => g.fontSize === 18 && g.unicode.trim()).map(g => g.unicode).join(""), "H9.H10.");
    assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 3, "items wrap");
    const targets = glyphs.filter(g => g.unicode.trim() && (g.fontSize === 18 ? shadowed : g.unicode === "Z"));
    assert.equal(paths.length, targets.length, "label and body effects stay independent");
    for (const [index, path] of paths.entries()) {
      const glyph = targets[index]!;
      shadowContour(path, glyph, glyph.fontSize === 18 ? 0.8 : 0.5, glyph.fontSize === 18 ? 0 : 192);
    }
  }
});
for (const route of ["sync", "file"] as const)
for (const [family, face, size, color, offset, paint] of [
  ["Arial", "LiberationSans", 12, "006699", 0.5, 0],
  ["Times New Roman", "LiberationSerif", 24, "CC0000", 1.1, 0],
  ["Courier New", "LiberationMono", 18, "000000", 0.8, 192]
] as const) it(`uses authored shadow font, size and color: ${family} ${size} (${route})`, async () => {
  const pdf = await convert(numbered(enabled, "", "", "space", family, size, color), route);
  const {glyphs, paths} = shadowPaint(pdf.getPage(0).evaluateDisplayList());
  const labels = glyphs.filter(g => g.fontSize === size && g.unicode.trim());
  assert.equal(labels.map(g => g.unicode).join(""), "H9.H10.");
  for (const glyph of labels) {
    assert.equal(glyph.fontName.split("+").at(-1), face);
    assert.deepEqual(glyph.color, {r: parseInt(color.slice(0, 2), 16) / 255, g: parseInt(color.slice(2, 4), 16) / 255, b: parseInt(color.slice(4, 6), 16) / 255});
  }
  const targets = glyphs.filter(g => g.unicode.trim() && (g.fontSize === size || g.unicode === "Z"));
  assert.equal(paths.length, targets.length);
  for (const [index, path] of paths.entries()) {
    const glyph = targets[index]!;
    shadowContour(path, glyph, glyph.fontSize === size ? offset : 0.5, glyph.fontSize === size ? paint : 192);
  }
});
for (const route of ["sync", "file"] as const) it(`keeps unstyled text and counters unchanged (${route})`, async () => {
  const input = numbered(enabled), files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const args = ["--convert-to", "txt", "/doc.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const text = new TextDecoder().decode(route === "sync" ? files.get("/doc.txt")! : await readFuseFile(fs, "/doc.txt"));
    // Both TXT importers preserve the labels and their default indentation.
    const plainFiles = new Map([["/doc.docx", numbered("")]]);
    if (route === "sync") assert.equal(runSofficeCliSync(args, plainFiles).exitCode, 0);
    else {
      const plain = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(plain, "/doc.docx", plainFiles.get("/doc.docx")!);
        assert.equal((await runSofficeFileCli(args, {filesystem: plain, stdout: {async write() {}}, stderr: {async write() {}}})).exitCode, 0);
        plainFiles.set("/doc.txt", await readFuseFile(plain, "/doc.txt"));
      } finally { await plain.destroy(); }
    }
    assert.equal(text, new TextDecoder().decode(plainFiles.get("/doc.txt")!));
    assert.equal(text, "    H9. body word word word word word word wordZ\n    H10. body word word word word word word wordZ\nAfter\n");
    assert.deepEqual(input, files.get("/doc.docx"));
    assert.deepEqual(input, await readFuseFile(fs, "/doc.docx"));
  } finally { await fs.destroy(); }
});

for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps shadowed labels bounded and output atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-numbering-shadow/label-effects-next-shadow-1-space.docx", import.meta.url)));
  const saved = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0, injected = false;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    if (failure === "storage failure" || failure === "cancel conversion") {
      const write = PagedStorage.prototype.write;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        if (new TextDecoder().decode(bytes).includes("/Artifact")) {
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
    if (failure === "storage failure" || failure === "cancel conversion") assert.ok(injected, "fails during shadow painting");
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});

it("keeps numbering shadow storage reads and writes bounded", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); writes++;
    return write.call(this, position, bytes);
  });
  const pdf = await convert(numbered(enabled), "command");
  assert.ok(reads > 0 && writes > 0);
  assert.equal(shadowPaint(pdf.getPage(0).evaluateDisplayList()).paths.length, 9);
});
