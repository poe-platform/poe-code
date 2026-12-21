import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-single-underline-outline/metrics.json" with {type: "json"};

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
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Single outlined underlines
// are white rectangles with a 0.25pt stroke in the independent underline color.
const contexts = ["body", "footnote", "endnote", "label-space", "label-tab", "label-nothing"] as const;
const orange = {r: 0.8, g: 0.2, b: 0}, blue = {r: 0, g: 0.4, b: 0.6}, white = {r: 1, g: 1, b: 1};
const geometry = (g: PdfPlacedGlyph) => [g.unicode, g.matrix.map(value => Math.round(value * 1e6) / 1e6), g.fontSize, g.fontName, Math.round(g.advanceWidth * 1e6) / 1e6];
for (const route of routes) for (const context of contexts)
it(`paints single underline outlines in ${context} (${route})`, async () => {
  const results = [];
  for (const variant of ["outline-1", "outline-0", "none-omitted"]) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-single-underline-outline/${context}-${variant}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    results.push(pdf.getPage(0).evaluateDisplayList());
  }
  const [enabled, disabled, omitted] = results;
  assert.deepEqual(disabled, omitted, "explicit false equals omitted");
  assert.deepEqual(enabled!.glyphs.map(geometry), disabled!.glyphs.map(geometry), "effect preserves glyphs and layout");
  for (const [index, glyph] of enabled!.glyphs.entries()) {
    const plain = disabled!.glyphs[index]!;
    const outlined = plain.color.r === 0 && plain.color.g === 0.4 && plain.color.b === 0.6;
    assert.equal(glyph.renderMode ?? 0, outlined ? 2 : 0);
    assert.deepEqual(glyph.color, outlined ? white : plain.color);
    if (outlined && glyph.unicode.trim()) {
      assert.deepEqual(glyph.outline?.strokeColor, blue);
      assert.equal(glyph.outline?.strokeWidth, 0.25);
    }
  }
  const lines = enabled!.paths.filter(path => path.strokeColor?.r === 0.8 && path.strokeColor.g === 0.2);
  assert.equal(lines.length, reference[context].length, "one rectangle per painted portion, including tab suffixes");
  for (const [index, path] of lines.entries()) {
    const expected = reference[context][index]!;
    assert.equal(path.strokeWidth, expected.width);
    assert.deepEqual(path.strokeColor, orange);
    assert.deepEqual(path.fillColor, white);
    const segment = path.segments[0]!;
    assert.equal(segment.kind, "rect");
    if (segment.kind !== "rect") continue;
    const actual = [segment.x, 792 - segment.y - segment.height, segment.x + segment.width, 792 - segment.y];
    for (let i = 0; i < 4; i++) assert.ok(Math.abs(actual[i]! - expected.rect[i]!) < 0.2, `${context} rectangle ${index}: ${actual} vs ${expected.rect}`);
  }
  assert.deepEqual(enabled!.paths.filter(path => !lines.includes(path)), disabled!.paths.filter(path => path.strokeColor?.r !== 0.8), "ordinary note separators stay unchanged");
});

const encode = (value: string) => new TextEncoder().encode(value);
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function styled(context: "body" | "footnote" | "endnote", outlined: boolean, underline = "single") {
  // Exercise outline composition with tracked text, outside ordinary untracked
  // device-width decoration; those spans have separate recorded controls.
  const paragraphs = [
    ["Arial", 12, "000000", ""],
    ["Times New Roman", 18, "FFFFFF", "<w:b/>"],
    ["Courier New", 24, "CC3300", "<w:i/>"]
  ].map(([family, size, color, face]) => `<w:p>
    <w:r><w:rPr><w:rStyle w:val="Child"/><w:rFonts w:ascii="${family}"/><w:sz w:val="${Number(size) * 2}"/><w:spacing w:val="1"/>${face}<w:u w:val="${underline}" w:color="${color}"/></w:rPr><w:t>HHHH HHHH HHHH HHHH HHHH HHHH</w:t></w:r>
    <w:r><w:rPr><w:rStyle w:val="Child"/><w:outline w:val="false"/><w:u w:val="single"/></w:rPr><w:t>ZZZZ</w:t></w:r>
    <w:r><w:t>plain</w:t></w:r></w:p>`).join("");
  const parts: Record<string, string> = {
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${context === "body" ? paragraphs : `<w:p><w:r><w:t>Body</w:t><w:${context}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="6000" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:color w:val="006699"/>${outlined ? "<w:outline/>" : ""}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`
  };
  if (context !== "body") {
    parts["word/_rels/document.xml.rels"] = `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${context}s" Target="${context}s.xml"/></Relationships>`;
    parts[`word/${context}s.xml`] = `<w:${context}s xmlns:w="${w}"><w:${context} w:id="1">${paragraphs}</w:${context}></w:${context}s>`;
  }
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, encode(xml)])));
}
for (const route of ["sync", "file"] as const) for (const context of ["body", "footnote", "endnote"] as const)
it(`composes inherited and reset effects with faces, sizes, colors and wrapping in ${context} (${route})`, async () => {
  const enabled = await convert(styled(context, true), route), plain = await convert(styled(context, false), route);
  assert.equal(enabled.pageCount, plain.pageCount);
  let rectangles = 0;
  for (let page = 0; page < enabled.pageCount; page++) {
    const actual = enabled.getPage(page).evaluateDisplayList(), control = plain.getPage(page).evaluateDisplayList();
    assert.deepEqual(actual.glyphs.map(geometry), control.glyphs.map(geometry));
    assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 3, "text wraps");
    for (const glyph of actual.glyphs.filter(g => g.unicode.trim())) {
      assert.equal(glyph.renderMode ?? 0, glyph.unicode === "H" ? 2 : 0);
      if (glyph.unicode === "H") assert.deepEqual(glyph.outline?.strokeColor, blue);
    }
    const outlines = actual.paths.filter(path => path.fillColor?.r === 1);
    rectangles += outlines.length;
    for (const path of outlines) {
      assert.equal(path.strokeWidth, 0.25);
      assert.deepEqual(path.fillColor, white);
      const rect = path.segments[0]!;
      assert.equal(rect.kind, "rect");
      if (rect.kind !== "rect") continue;
      // Compare to independently painted plain underlines. Word/space portions
      // combine into one outline, without interior vertical edges.
      const lines = control.paths.filter(line => line.segments[0]?.kind === "move" && line.segments[1]?.kind === "line"
        && Math.abs(line.segments[0].y - rect.y - rect.height / 2) < 0.001
        && line.segments[0].x >= rect.x - 0.001 && line.segments[1].x <= rect.x + rect.width + 0.001);
      assert.ok(lines.length > 0);
      for (const line of lines) {
        assert.ok(Math.abs(line.strokeWidth - rect.height) < 0.001);
        assert.deepEqual(line.strokeColor, path.strokeColor);
      }
      const points = lines.flatMap(line => line.segments.flatMap(segment => "x" in segment ? [segment.x] : []));
      assert.ok(Math.abs(Math.min(...points) - rect.x) < 0.001);
      assert.ok(Math.abs(Math.max(...points) - rect.x - rect.width) < 0.001);
    }
    const isReset = (path: typeof actual.paths[number]) => path.strokeColor?.r === 0 && path.strokeColor.g === 0.4;
    assert.deepEqual(actual.paths.filter(isReset), control.paths.filter(isReset), "reset underlines remain solid");
  }
  assert.ok(rectangles > 3);
});
for (const route of ["sync", "file"] as const) for (const kind of ["double", "words", "dotted", "wave"])
it(`leaves ${kind} underline paint unchanged with outline text (${route})`, async () => {
  const enabled = (await convert(styled("body", true, kind), route)).getPage(0).evaluateDisplayList();
  const plain = (await convert(styled("body", false, kind), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(enabled.paths, plain.paths);
  assert.deepEqual(enabled.glyphs.map(geometry), plain.glyphs.map(geometry));
});

function numbered(suffix: string, outlined: boolean, reset: boolean) {
  const properties = `<w:u w:val="single" w:color="CC3300"/>${reset ? '<w:outline w:val="0"/>' : ""}`;
  const level = (properties: string) => `<w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="H%1."/><w:suff w:val="${suffix}"/><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:color w:val="006699"/>${properties}</w:rPr></w:lvl>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${[1, 2].map(() => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:outline w:val="0"/></w:rPr><w:t>body word word word word word word word</w:t></w:r><w:r><w:rPr><w:outline w:val="0"/></w:rPr><w:t>Z</w:t></w:r></w:p>`).join("")}<w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="5600" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/numbering.xml": `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1">${level(properties)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr>${outlined ? "<w:outline/>" : ""}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, text]) => [name, encode(text)])));
}
for (const route of ["sync", "file"] as const) for (const suffix of ["space", "tab", "nothing"])
it(`inherits and resets single underline outline on wrapped numbering with ${suffix} suffix (${route})`, async () => {
  const enabled = (await convert(numbered(suffix, true, false), route)).getPage(0).evaluateDisplayList();
  const reset = (await convert(numbered(suffix, true, true), route)).getPage(0).evaluateDisplayList();
  const omitted = (await convert(numbered(suffix, false, false), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(reset, omitted);
  assert.deepEqual(enabled.glyphs.map(geometry), reset.glyphs.map(geometry));
  assert.ok(new Set(enabled.glyphs.map(g => g.baselineY)).size > 3);
  assert.equal(enabled.paths.length, suffix === "tab" ? 4 : 2);
  for (const path of enabled.paths) {
    assert.equal(path.segments[0]?.kind, "rect");
    assert.equal(path.strokeWidth, 0.25);
    assert.deepEqual(path.strokeColor, orange);
    assert.deepEqual(path.fillColor, white);
  }
  for (const glyph of enabled.glyphs.filter(g => g.unicode.trim())) {
    assert.equal(glyph.renderMode ?? 0, glyph.fontSize === 18 ? 2 : 0);
    assert.deepEqual(glyph.color, glyph.fontSize === 18 ? white : {r: 0, g: 0, b: 0});
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps outlined underlines bounded and output atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-single-underline-outline/label-space-outline-1.docx", import.meta.url)));
  const saved = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    if (failure === "storage failure" || failure === "cancel conversion") {
      const write = PagedStorage.prototype.write; let writes = 0;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        if (++writes === 8) {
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
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});
