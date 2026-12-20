import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const style = (id: string, name: string, properties = "", base = "", type = "character") =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", definitions = "", label = "", anchor = "", custom = false, family = "Arial", size = 11) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:rPr>${anchor}</w:rPr><w:${kind}Reference w:id="1"${custom ? ' w:customMarkFollows="1"' : ""}/>${custom ? "<w:t>*</w:t>" : ""}</w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:rPr>${label}</w:rPr><w:${kind}Ref/></w:r><w:r><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([name, value]) => [name, encode(value)])));
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file" = "command") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
  fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    const retained = route === "command" || route === "file";
    assert.deepEqual(input, original);
    assert.deepEqual(retained ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    return pdf;
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 2.7.2: generated note labels use dedicated
// single-strike, regardless of marker binding or direct single-strike. Ordinary
// note text stays plain. Line placement and advance are deliberately not oracle assertions.
const on = '<w:strike w:val="1"/>', off = '<w:strike w:val="0"/>';
function strikeCoverage(display: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>) {
  return display.glyphs.map(glyph => display.paths.filter(path => {
    const [start, end] = path.segments, middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
      && start.y === end.y && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
  }).length);
}
for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const) {
  it(`${kind} generated label dedicated single-strike (${route})`, async t => {
    const dedicated = style("Dedicated", `${kind} reference`, on);
    const control = (await convert(fixture(kind), route)).getPage(0).evaluateDisplayList();
    for (const [name, definitions, label, expected] of [
      ["plain", "", "", false],
      ["unbound", dedicated, "", true],
      ["bound", dedicated, '<w:rStyle w:val="Dedicated"/>', true],
      ["dedicated on overrides direct off", dedicated, off, true],
      ["dedicated off overrides direct on", style("Dedicated", `${kind} reference`, off), on, false],
      ["absent property ignores direct on", style("Dedicated", `${kind} reference`), on, false],
      ["missing style ignores direct on", "", on, false],
      ["custom style does not apply implicitly", style("Dedicated", "Custom reference", on), "", false],
      ["wrong kind", style("Dedicated", kind === "footnote" ? "endnote reference" : "footnote reference", on), "", false],
      ["inherited dedicated property", style("Base", "Base", on) + style("Dedicated", `${kind} reference`, "", "Base"), "", true],
      ["dedicated reset overrides base", style("Base", "Base", on) + style("Dedicated", `${kind} reference`, off, "Base"), on, false]
    ] as const) await t.test(name, async () => {
      const pdf = await convert(fixture(kind, definitions, label), route);
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList(), marker = kind === "footnote" ? "1" : "i";
      assert.equal(display.glyphs.map(g => g.unicode).join(""), `Body${marker}${marker}NOTE`);
      assert.deepEqual(display.glyphs, control.glyphs, "single-strike preserves glyphs, fonts, color, sizes and layout");
      const coverage = strikeCoverage(display);
      assert.equal(coverage[5], Number(expected), "generated label strike");
      assert.ok(coverage.slice(6).every(count => count === 0), "ordinary note text stays plain");
      const anchorControl = (await convert(fixture(kind, definitions), route)).getPage(0).evaluateDisplayList();
      assert.deepEqual(coverage.slice(0, 5), strikeCoverage(anchorControl).slice(0, 5), "label formatting leaves the body anchor unchanged");
    });
  });
  it(`${kind} preserves marker-run double strike (${route})`, async () => {
    const display = (await convert(fixture(kind, "", "<w:dstrike/>"), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(strikeCoverage(display), [0, 0, 0, 0, 0, 2, 0, 0, 0, 0]);
  });
  it(`${kind} preserves custom labels and direct body anchor strike (${route})`, async () => {
    const display = (await convert(fixture(kind, "", on, on, true), route)).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Body**NOTE");
    assert.deepEqual(strikeCoverage(display), [0, 0, 0, 0, 1, 1, 0, 0, 0, 0]);
  });
}
// Recorded LibreOffice WASM 2.7.2: generated single-strike starts at the label's
// glyph paint origin, with its length truncated in integer device units.
function labelStrikeOrigin(display: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>) {
  const glyph = display.glyphs[5]!;
  const strokes = display.paths.filter(path => {
    const [start, end] = path.segments;
    return start?.kind === "move" && end?.kind === "line" && start.y === end.y
      && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2
      && Math.abs(start.x - glyph.matrix[4]) < 1;
  });
  assert.equal(strokes.length, 1);
  const start = strokes[0]!.segments[0]!;
  assert.ok(start.kind === "move");
  assert.ok(Math.abs(start.x - glyph.matrix[4]) < 0.00001, `strike ${start.x}, glyph ${glyph.matrix[4]}`);
  return strokes[0]!;
}
// Recorded LibreOffice WASM 2.7.2 label spans and vertical metrics, in points.
// Include unchanged-width controls and the Arial 18pt endnote 3.996 -> 4 boundary.
for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const)
  for (const [family, metrics] of [
    ["Arial", [[10, 5.5, 2.2, 2.6, 0.5], [11, 6.1, 2.4, 2.9, 0.6], [12, 6.6, 2.6, 3.1, 0.6], [18, 10, 4, 4.7, 1]]],
    ["Times New Roman", [[10, 5, 2.7, 2.6, 0.6], [11, 5.5, 3, 2.8, 0.6], [12, 6, 3.3, 3.1, 0.7], [18, 9, 5, 4.7, 1]]],
    ["Courier New", [[10, 6, 6, 2.3, 0.7], [11, 6.6, 6.6, 2.5, 0.8], [12, 7.2, 7.2, 2.8, 0.8], [18, 10.8, 10.8, 4.2, 1.3]]]
  ] as const) for (const [size, footnoteWidth, endnoteWidth, offset, thickness] of metrics)
    it(`${kind} label strike uses device width at glyph origin at ${size}pt ${family} (${route})`, async () => {
      const definitions = style("Dedicated", `${kind} reference`, on);
      const input = fixture(kind, definitions, '<w:rStyle w:val="Dedicated"/>', "", false, family, size);
      const display = (await convert(input, route)).getPage(0).evaluateDisplayList();
      const stroke = labelStrikeOrigin(display), [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(end.x - start.x - (kind === "footnote" ? footnoteWidth : endnoteWidth)) < 0.00001);
      assert.ok(Math.abs(start.y - display.glyphs[5]!.baselineY - offset) < 0.00001);
      assert.equal(stroke.strokeWidth, thickness);
      const control = (await convert(fixture(kind, "", "", "", false, family, size), route)).getPage(0).evaluateDisplayList();
      assert.deepEqual(display.glyphs, control.glyphs, "label strike leaves all glyph paint and layout unchanged");
      assert.ok(strikeCoverage(display).slice(6).every(count => count === 0));
    });
for (const kind of ["footnote", "endnote"] as const) for (const route of ["async", "file"] as const) it(`${kind} generated note-label strike API parity (${route})`, async () => {
  const input = fixture(kind, style("Dedicated", `${kind} reference`, on), off);
  const display = (await convert(input, route)).getPage(0).evaluateDisplayList();
  const [start, end] = labelStrikeOrigin(display).segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(end.x - start.x - (kind === "footnote" ? 6.1 : 2.4)) < 0.00001);
  assert.equal(strikeCoverage(display)[5], 1);
  assert.ok(strikeCoverage(display).slice(6).every(count => count === 0));
});
