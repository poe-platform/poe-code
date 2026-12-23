import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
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

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2.
// The package parts are unchanged apart from each recorded numbering definition.
const source = new Uint8Array(readFileSync(new URL("./fixtures/docx-list-marker-double-strike/source.docx", import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/docx-list-marker-double-strike/reference.json", import.meta.url), "utf8")) as {
  name: string; numbering: string; glyphs: [string, number, number, string, number][]; strokes: number[][];
}[];
for (const route of routes) for (const expected of reference.filter(item => route === "command" || route === "sync" || item.name === "dstrike-space"))
  it(`retains numbering double strike and control layout: ${expected.name} (${route})`, async () => {
    const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "word/numbering.xml": encode(expected.numbering)});
    const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    const glyphs = display.glyphs.filter(glyph => glyph.unicode.trim());
    assert.equal(glyphs.length, expected.glyphs.length);
    for (const [index, glyph] of glyphs.entries()) {
      const [text, x, y, font, size] = expected.glyphs[index]!;
      assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize], [text, font, size]);
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.15, `${text} x=${glyph.matrix[4]} expected ${x}`);
      assert.ok(Math.abs(glyph.baselineY - (page.height - y)) < 0.001);
    }
    if (expected.name.startsWith("none")) assert.equal(display.paths.length, 0);
    if (!expected.name.startsWith("dstrike")) return;
    // Runs may split the same horizontal stroke at a space; compare its painted
    // union, including the suffix, without requiring identical PDF operators.
    for (const y of [...new Set(expected.strokes.map(stroke => stroke[1]!))]) {
      const strokes = display.paths.filter(path => path.segments.some(point => "y" in point && Math.abs(point.y - (792 - y)) < 0.001));
      assert.ok(strokes.length > 0, `missing double strike at ${y}`);
      const endpoints = strokes.flatMap(path => {
        assert.equal(path.strokeWidth, 0.4);
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
        const [start, end] = path.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        assert.equal(start.y, end.y);
        return [start.x, end.x];
      });
      const recorded = expected.strokes.filter(stroke => stroke[1] === y);
      assert.ok(Math.abs(Math.min(...endpoints) - Math.min(...recorded.map(stroke => stroke[0]!))) < 0.15);
      assert.ok(Math.abs(Math.max(...endpoints) - Math.max(...recorded.map(stroke => stroke[2]!))) < 0.15);
    }
    for (const path of display.paths) {
      const point = path.segments[0]!;
      assert.ok("y" in point && expected.strokes.some(stroke => Math.abs(point.y - (792 - stroke[1]!)) < 0.001), "no extra body strokes");
    }
  });

function document(suffix = "space") {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const level = (index: number, strike: string) => `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${index ? "%1.%2)" : "%1)"}"/><w:suff w:val="${suffix}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/>${strike}</w:rPr></w:lvl>`;
  const paragraph = (id: number, index = 0) => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:numId w:val="${id}"/><w:ilvl w:val="${index}"/></w:numPr></w:pPr><w:r><w:rPr><w:dstrike w:val="0"/></w:rPr><w:t>Body words wrap onto another line and END</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${paragraph(1)}${paragraph(1, 1)}${paragraph(1, 1)}${paragraph(1)}${paragraph(1, 1)}${paragraph(2)}${paragraph(3)}<w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:dstrike w:val="1"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${level(0, '<w:dstrike w:val="1"/>')}${level(1, '<w:dstrike/>')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/></w:lvlOverride></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '<w:dstrike w:val="0"/>')}</w:lvlOverride></w:num><w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '')}</w:lvlOverride></w:num></w:numbering>`)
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
      return start.kind === "move" && Math.abs(start.y - (label[0]!.baselineY + 3.8)) < 0.001;
    });
    assert.equal(strokes.length > 0, index !== 5, `marker ${expected[index]}`);
    const lower = paths.filter(path => { const point = path.segments[0]!; return point.kind === "move" && Math.abs(point.y - label[0]!.baselineY - 2) < 0.001; });
    assert.equal(lower.length, strokes.length);
    // Strikes share the glyph paint origin, including the numbering suffix.
    const right = suffix === "tab" ? line.find(g => g.unicode === "B")!.matrix[4] : label[0]!.matrix[4] + (label.length + Number(suffix === "space")) * 8.4;
    for (const stroke of [...strokes, ...lower]) {
      const [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(stroke.strokeWidth - 0.6) < 0.001);
      assert.ok(start.x >= label[0]!.matrix[4] - 1e-10);
      assert.ok(end.x <= right + 0.001);
    }
    if (index !== 5) {
      const endpoints = strokes.flatMap(path => path.segments.map(segment => "x" in segment ? segment.x : 0));
      assert.ok(Math.abs(Math.min(...endpoints) - label[0]!.matrix[4]) < 0.001);
      // Tab ink ends at the logical stop; the body glyph origin adds 0.1pt.
      assert.ok(Math.abs(Math.max(...endpoints) - right) < (suffix === "tab" ? 0.11 : 0.001), `strike endpoint ${Math.max(...endpoints)}, body ${right}`);
    }
  }
  assert.ok(lines.length > markers.length);
  for (const line of lines.filter(line => !markers.includes(line))) {
    assert.equal(line[0]!.matrix[4], 108.1);
    assert.ok(!paths.some(path => path.segments.some(segment => "y" in segment && Math.abs(segment.y - line[0]!.baselineY) < 3)), "no strike on wrapped body");
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`preserves double-struck-list source and existing PDF on ${failure}`, async t => {
  const input = document(), previous = encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel numbering double strike");
  let cancelled = false;
  if (failure === "cancel") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const result = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "dstrike") { cancelled = true; controller.abort(reason); }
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

for (const route of ["command", "sync"] as const) it(`resolves single and double strike independently across paragraph and level properties (${route})`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["", "<w:dstrike/>", 2],
    ["<w:dstrike/>", "", 2],
    ["<w:dstrike/>", '<w:dstrike w:val="0"/>', 0],
    ["<w:dstrike/>", '<w:dstrike w:val="false"/><w:strike/>', 1],
    ["<w:strike/>", '<w:dstrike w:val="off"/>', 1],
    ["<w:strike/>", '<w:dstrike w:val="0"/>', 1],
    ["<w:strike/>", '<w:dstrike w:val="false"/>', 1],
    ["<w:strike/>", "<w:dstrike/>", 2],
    ["<w:dstrike/>", '<w:strike w:val="0"/>', 2],
    ["", '<w:strike/><w:dstrike w:val="0"/>', 1],
    ["", '<w:dstrike/><w:strike w:val="0"/>', 2],
    ["", '<w:strike w:val="0"/><w:dstrike/>', 2]
  ] as const;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${cases.map((_, index) => `<w:p><w:pPr><w:pStyle w:val="S${index}"/><w:numPr><w:numId w:val="${index + 1}"/></w:numPr></w:pPr><w:r><w:rPr><w:strike w:val="0"/><w:dstrike w:val="0"/></w:rPr><w:t>Body</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${cases.map(([paragraph], index) => `<w:style w:type="paragraph" w:styleId="S${index}"><w:rPr>${paragraph}</w:rPr></w:style>`).join("")}</w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${ns}>${cases.map(([, level], index) => `<w:abstractNum w:abstractNumId="${index + 1}"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:suff w:val="space"/><w:rPr>${level}</w:rPr></w:lvl></w:abstractNum><w:num w:numId="${index + 1}"><w:abstractNumId w:val="${index + 1}"/></w:num>`).join("")}</w:numbering>`)
  });
  const {glyphs, paths} = (await convert(input, route)).getPage(0).evaluateDisplayList();
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, cases.length);
  for (const [index, line] of lines.entries()) {
    assert.equal(line.map(g => g.unicode).join(""), "1. Body");
    for (const [at, glyph] of line.entries()) {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x <= x && end.x >= x && start.y > glyph.baselineY && start.y < glyph.baselineY + 4;
      });
      assert.equal(strokes.length, at < 3 ? cases[index]![2] : 0, `case ${index}, glyph ${glyph.unicode}`);
    }
  }
});

for (const alignment of ["center", "right"]) for (const route of ["command", "sync"] as const)
  it(`preserves ${alignment}-aligned label layout with double strike (${route})`, async () => {
    const numbering = reference.find(item => item.name === "dstrike-space")!.numbering.replace('w:lvlJc w:val="left"', `w:lvlJc w:val="${alignment}"`);
    const input = (properties: string) => createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "word/numbering.xml": encode(numbering.replace('<w:dstrike w:val="1"/>', properties))});
    const struck = (await convert(input('<w:dstrike w:val="1"/>'), route)).getPage(0).evaluateDisplayList();
    const plain = (await convert(input(""), route)).getPage(0).evaluateDisplayList();
    const layout = (display: typeof plain) => display.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix, g.advanceWidth]);
    assert.deepEqual(layout(struck), layout(plain));
    assert.ok(struck.paths.length > 0);
    assert.equal(plain.paths.length, 0);
  });
