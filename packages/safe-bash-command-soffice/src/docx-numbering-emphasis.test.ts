import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-numbering-emphasis/metrics.json" with {type: "json"};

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
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Coordinates are PDF points.
function close(actual: number, expected: number, label: string, tolerance = 0.2) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}
for (const route of routes)
for (const sample of reference.filter(sample => route === "sync" || route === "file" || sample.name.endsWith("-space")))
it(`preserves numbering emphasis ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-numbering-emphasis/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const {glyphs: all, paths} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(paths.length, sample.marks.length, "marks cover label letters, digits and punctuation only");
  const glyphs = all.filter(g => g.unicode.trim());
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.unicode, expected.text);
    assert.equal(glyph.fontSize, expected.size);
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    close(glyph.matrix[4], expected.x, "label/body horizontal position");
    close(glyph.baselineY, expected.y, "baseline and line reservation", 0.051);
    assert.deepEqual(Object.values(glyph.color!), expected.color);
  }
  for (const [index, mark] of paths.entries()) {
    assert.deepEqual(mark.fillColor, {r: 0, g: 0.4, b: 0.6});
    const points = mark.segments.flatMap(s => "x" in s ? [[s.x, 792 - s.y]] : []);
    const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    for (let edge = 0; edge < 4; edge++) close(bounds[edge]!, sample.marks[index]![edge]!, "mark ink bounds");
    assert.equal(mark.segments.filter(s => s.kind === "close").length, sample.name.includes("-circle-") ? 2 : 1);
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function numbered(properties: string, inherited = "", override = "", suffix = "space", family = "Arial", size = 18, color = "006699", face = "") {
  const level = (properties: string) => `<w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="H %1."/><w:suff w:val="${suffix}"/><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/><w:color w:val="${color}"/>${face}${properties}</w:rPr></w:lvl>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${[1, 2].map(() => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:em w:val="none"/></w:rPr><w:t>body word word word word word word word</w:t></w:r><w:r><w:rPr><w:em w:val="dot"/></w:rPr><w:t>Z</w:t></w:r></w:p>`).join("")}<w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="5600" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/numbering.xml": `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1">${level(properties)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override ? `<w:lvlOverride w:ilvl="0">${level(override)}</w:lvlOverride>` : ""}</w:num></w:numbering>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr>${inherited}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, text]) => [name, encode(text)])));
}
const enabled = '<w:em w:val="dot"/>', disabled = '<w:em w:val="none"/>';
for (const route of ["sync", "file"] as const)
it(`inherits, overrides and resets numbering emphasis with wrapped body text (${route})`, async () => {
  for (const [direct, inherited, override, suffix, marked] of [
    [enabled, "", "", "space", true], ["", enabled, "", "tab", true],
    [disabled, enabled, "", "nothing", false], [enabled, "", disabled, "space", false],
    [disabled, "", enabled, "tab", true], [enabled, "", "<w:rStyle w:val=\"Empty\"/>", "nothing", false]
  ] as const) {
    const plain = (await convert(numbered("", "", "", suffix), route)).getPage(0).evaluateDisplayList();
    const {glyphs, paths} = (await convert(numbered(direct, inherited, override, suffix), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(glyphs.map(g => [g.unicode, Number(g.matrix[4].toFixed(6)), g.fontSize, g.fontName]), plain.glyphs.map(g => [g.unicode, Number(g.matrix[4].toFixed(6)), g.fontSize, g.fontName]), "emphasis preserves author text, counters and horizontal layout");
    const labels = glyphs.filter(g => g.fontSize === 18 && g.unicode.trim());
    assert.equal(labels.map(g => g.unicode).join(""), "H9.H10.");
    assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 3, "body wraps");
    const labelMarks = paths.filter(p => p.fillColor?.b === 0.6);
    assert.equal(labelMarks.length, marked ? labels.length : 0, "spaces and suffixes receive no marks");
    assert.equal(paths.length - labelMarks.length, 2, "only the independently styled Z in each body receives a mark");
    if (!marked) assert.deepEqual(glyphs, plain.glyphs, "none reset restores plain geometry");
    else assert.ok(glyphs[0]!.baselineY < plain.glyphs[0]!.baselineY, "above marks reserve ascent");
    const after = glyphs.filter(g => g.unicode.trim()).slice(-5);
    assert.equal(after.map(g => g.unicode).join(""), "After");
    assert.ok(after.every(g => g.color?.r === 0 && g.color.g === 0 && g.color.b === 0));
  }
});
for (const route of ["sync", "file"] as const)
for (const [family, font, size, face] of [
  ["Arial", "LiberationSans-Bold", 12, "<w:b/>"],
  ["Times New Roman", "LiberationSerif-Italic", 24, "<w:i/>"],
  ["Courier New", "LiberationMono-BoldItalic", 18, "<w:b/><w:i/>"]
] as const) it(`uses label emphasis font metrics: ${font} ${size} (${route})`, async () => {
  for (const kind of ["dot", "circle", "comma", "underDot"]) {
    const {glyphs, paths} = (await convert(numbered(`<w:em w:val="${kind}"/>`, "", "", "space", family, size, "006699", face), route)).getPage(0).evaluateDisplayList();
    const labels = glyphs.filter(g => g.color?.b === 0.6 && g.unicode.trim());
    const marks = paths.filter(p => p.fillColor?.b === 0.6);
    assert.equal(labels.map(g => g.unicode).join(""), "H9.H10.");
    assert.equal(marks.length, labels.length);
    for (const [index, glyph] of labels.entries()) {
      assert.equal(glyph.fontName.split("+").at(-1), font);
      assert.equal(glyph.fontSize, size);
      const mark = marks[index]!;
      const points = mark.segments.flatMap(s => "x" in s ? [[s.x, s.y]] : []);
      const left = Math.min(...points.map(p => p[0]!)), right = Math.max(...points.map(p => p[0]!));
      const ink = glyph.outline!.segments.flatMap(s => "x" in s ? [s.x] : []);
      // Writer offsets the shape by its full diameter from the glyph ink center.
      close(right, (Math.min(...ink) + Math.max(...ink)) / 2 - 0.1, "mark placement follows glyph ink", 0.15);
      assert.ok(points.every(p => kind === "underDot" ? p[1]! < glyph.baselineY : p[1]! > glyph.baselineY), "mark stays on the selected side");
      assert.equal(mark.segments.filter(s => s.kind === "close").length, kind === "circle" ? 2 : 1);
      if (kind === "comma") assert.equal(mark.segments.filter(s => s.kind === "cubic").length, 7);
      else close(right - left, size * (kind === "circle" ? 0.22 : 0.15), "mark scales with font metrics", 0.6);
    }
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps emphasized labels bounded and output atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-numbering-emphasis/label-emphasis-next-dot-space.docx", import.meta.url)));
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
        if (new TextDecoder().decode(bytes).includes("f*\n")) {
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
    if (failure === "storage failure" || failure === "cancel conversion") assert.ok(injected, "fails during emphasis painting");
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});

it("keeps numbering emphasis storage reads and writes bounded", async t => {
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
  assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 9);
});
