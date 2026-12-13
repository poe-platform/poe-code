import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";

const encode = (text: string) => new TextEncoder().encode(text);
const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384, "bounded backing writes"); return write(...args); };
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

// Recorded LibreOffice WASM 24.8.8.0.0 (converter 2.7.2) reference:
// Level strokes include the space suffix; paragraph strike affects label and body.
for (const route of routes) for (const name of ["plain", "paragraph", "level", "reset"]) it(`preserves DOCX numbering strike ${name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-marker-strike/list-label-format-next-strike-${name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), {glyphs, paths} = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 3);
  assert.equal(paths.length === 0, name === "plain");
  for (const [index, line] of lines.entries()) {
    assert.equal(line.map(g => g.unicode).join(""), `${index + 9}. Item ${index + 1}`);
    assert.ok(line.every(g => g.fontSize === 11 && g.fontName === "LiberationSans"));
    assert.ok(Math.abs(line[0]!.matrix[4] - 108.1) < 0.16);
    assert.ok(Math.abs(line.find(g => g.unicode === "I")!.matrix[4] - (index ? 126.35 : 120.25)) < 0.16);
    assert.ok(Math.abs(line[0]!.baselineY - (709.7 - 24.5 * index)) < 0.001);
    const strokes = paths.filter(path => {
      const first = path.segments[0]!;
      return first.kind === "move" && Math.abs(first.y - (712.6 - 24.5 * index)) < 0.001;
    });
    if (name === "plain") { assert.equal(strokes.length, 0); continue; }
    assert.ok(strokes.length > 0, `missing strike on line ${index + 1}`);
    let left = Infinity, right = -Infinity;
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(stroke.strokeWidth - 0.6) < 0.001);
      assert.deepEqual(stroke.strokeColor, {r: 0, g: 0, b: 0});
      left = Math.min(left, start.x); right = Math.max(right, end.x);
    }
    assert.ok(Math.abs(left - (name !== "reset" ? 108.1 : index ? 126.35 : 120.25)) < 0.16, `left ${left}`);
    assert.ok(Math.abs(right - (name === "level" ? index ? 126.4 : 120.3 : index ? 156.85 : 150.75)) < 0.16, `right ${right}`);
    for (const [glyphIndex, glyph] of line.entries()) {
      const center = glyph.matrix[4] + glyph.advanceWidth / 2;
      const covered = strokes.some(stroke => {
        const [start, end] = stroke.segments;
        return start?.kind === "move" && end?.kind === "line" && center > start.x && center < end.x;
      });
      assert.equal(covered, name === "paragraph" || (name === "level" ? glyphIndex < (index ? 4 : 3) : glyphIndex >= (index ? 4 : 3)), glyph.unicode);
    }
  }
});

function document(suffix = "space") {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const level = (index: number, strike: string) => `<w:lvl w:ilvl="${index}"><w:numFmt w:val="decimal"/><w:lvlText w:val="${index ? "%1.%2)" : "%1)"}"/><w:suff w:val="${suffix}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/>${strike}</w:rPr></w:lvl>`;
  const paragraph = (id: number, index = 0) => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:numId w:val="${id}"/><w:ilvl w:val="${index}"/></w:numPr></w:pPr><w:r><w:rPr><w:strike w:val="0"/></w:rPr><w:t>Body words wrap onto another line and END</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${paragraph(1)}${paragraph(1, 1)}${paragraph(1, 1)}${paragraph(1)}${paragraph(1, 1)}${paragraph(2)}${paragraph(3)}<w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:strike w:val="1"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${level(0, '<w:strike w:val="1"/>')}${level(1, '<w:strike/>')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/></w:lvlOverride></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0">${level(0, '<w:strike w:val="0"/>')}</w:lvlOverride></w:num><w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0">${level(0, '')}</w:lvlOverride></w:num></w:numbering>`)
  });
}

for (const suffix of ["space", "nothing", "tab"]) for (const route of ["command", "sync"] as const) it(`preserves level inheritance, resets, multilevel counters and wrapping with ${suffix} (${route})`, async () => {
  const pdf = await convert(document(suffix), route), {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  const markers = lines.filter(line => line.some(g => g.unicode === ")"));
  assert.equal(markers.length, 7);
  const expected = ["9)", "9.1)", "9.2)", "10)", "10.1)", "1)", "1)"];
  for (const [index, line] of markers.entries()) {
    const label = line.slice(0, line.findIndex(g => g.unicode === ")") + 1);
    assert.equal(label.map(g => g.unicode).join(""), expected[index]);
    assert.ok(label.every(g => g.fontSize === 14 && g.fontName === "LiberationMono"));
    const strokes = paths.filter(path => {
      const start = path.segments[0]!;
      return start.kind === "move" && Math.abs(start.y - (label[0]!.baselineY + 3.2)) < 0.001;
    });
    assert.equal(strokes.length > 0, index !== 5, `marker ${expected[index]}`);
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(stroke.strokeWidth - 1) < 0.001);
      assert.ok(start.x >= label[0]!.matrix[4]);
      assert.ok(end.x <= label[0]!.matrix[4] + (label.length + Number(suffix === "space")) * 8.4 + 0.001);
    }
    if (index !== 5) {
      const endpoints = strokes.flatMap(path => path.segments.map(segment => "x" in segment ? segment.x : 0));
      assert.ok(Math.abs(Math.min(...endpoints) - label[0]!.matrix[4]) < 0.001);
      assert.ok(Math.abs(Math.max(...endpoints) - label[0]!.matrix[4] - (label.length + Number(suffix === "space")) * 8.4) < 0.001);
    }
  }
  assert.ok(lines.length > markers.length);
  for (const line of lines.filter(line => !markers.includes(line))) {
    assert.equal(line[0]!.matrix[4], 108);
    assert.ok(!paths.some(path => path.segments.some(segment => "y" in segment && Math.abs(segment.y - line[0]!.baselineY) < 3)), "no strike on wrapped body");
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`preserves struck-list source and existing PDF on ${failure}`, async t => {
  const input = document(), previous = encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel numbering strike");
  let cancelled = false;
  if (failure === "cancel") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const result = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "strike") { cancelled = true; controller.abort(reason); }
      return result;
    });
  }
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel") assert.equal(cancelled, true);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});
