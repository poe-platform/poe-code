import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const style = (id: string, name: string, properties = "") =>
  `<w:style w:type="character" w:styleId="${id}"><w:name w:val="${name}"/><w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", definitions = "", anchor = "", label = "", family = "Arial", size = 11) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:rPr>${anchor}</w:rPr><w:t>BEFORE</w:t><w:${kind}Reference w:id="1"/><w:t>AFTER</w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:rPr>${label}</w:rPr><w:${kind}Ref/></w:r><w:r><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([name, value]) => [name, encode(value)])));
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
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
    return PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 2.7.2 single-strike presence and precedence.
// The generated note-area label keeps its existing formatting independently.
const on = '<w:strike w:val="1"/>', off = '<w:strike w:val="0"/>', binding = '<w:rStyle w:val="Dedicated"/>';
for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const) {
  it(`${kind} dedicated anchor strike precedence (${route})`, async t => {
    const canonical = `${kind} reference`, definition = style("Dedicated", canonical, on);
    const control = (await convert(fixture(kind), route)).getPage(0).evaluateDisplayList();
    for (const [name, definitions, anchor, label, expected, surrounding] of [
      ["plain", "", "", "", false, false],
      ["unbound", definition, "", "", true, false],
      ["anchor bound", definition, binding, "", true, true],
      ["label bound", definition, "", binding, true, false],
      ["both bound", definition, binding, binding, true, true],
      ["dedicated on overrides direct off", definition, off, "", true, false],
      ["label direct off", definition, "", off, true, false],
      ["dedicated off overrides direct on", style("Dedicated", canonical, off), on, "", false, true],
      ["label direct on", style("Dedicated", canonical, off), "", on, false, false],
      ["absent property preserves direct on", style("Dedicated", canonical), on, on, true, true],
      ["absent style preserves direct on", "", on, on, true, true],
      ["custom name does not apply implicitly", style("Dedicated", "Custom reference", on), "", "", false, false],
      ["implicit on", style("Dedicated", canonical, "<w:strike/>"), off, "", true, false],
      ["false reset", style("Dedicated", canonical, '<w:strike w:val="false"/>'), on, "", false, true],
      ["bound on overrides direct off", definition, binding + off, "", true, false]
    ] as const) await t.test(name, async () => {
      const pdf = await convert(fixture(kind, definitions, anchor, label), route);
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0).evaluateDisplayList();
      const textStyle = (glyphs: typeof page.glyphs) => glyphs.map(({unicode, fontName, fontSize, color}) => ({unicode, fontName, fontSize, color}));
      assert.deepEqual(textStyle(page.glyphs), textStyle(control.glyphs), "strike preserves text, fonts and color");
      // Splitting decorated portions rounds their advances to twentieths of a point.
      page.glyphs.forEach((glyph, i) => glyph.matrix.forEach((value, j) =>
        assert.ok(Math.abs(value - control.glyphs[i]!.matrix[j]!) < 0.05, "strike preserves glyph positions")));
      const marker = kind === "footnote" ? "1" : "i";
      assert.equal(page.glyphs.map(g => g.unicode).join(""), `BodyBEFORE${marker}AFTER${marker}NOTE`);
      for (const [index, glyph] of page.glyphs.entries()) {
        if (index === 16) continue; // Generated label decorations have their own regressions.
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = page.paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
            && start.y === end.y && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
        });
        const struck = index === 10 ? expected : index >= 4 && index < 16 && surrounding;
        assert.equal(strokes.length, Number(struck), `strike coverage at ${index}: ${glyph.unicode}`);
      }
    });
  });
}
for (const route of ["async", "file"] as const) for (const strike of [on, off])
it(`dedicated anchor strike API parity (${route}, ${strike})`, async () => {
  const input = fixture("footnote", style("Dedicated", "footnote reference", strike), strike === on ? off : on);
  const actual = (await convert(input, route)).getPage(0).evaluateDisplayList();
  const expected = (await convert(input, "command")).getPage(0).evaluateDisplayList();
  assert.deepEqual(actual, expected);
});

// Recorded @matbee/libreoffice-converter 2.7.2 WASM anchor spans.
for (const route of ["command", "sync"] as const) for (const [kind, family, size, width, rise, thickness] of [
  ["footnote", "Arial", 10, 3.2, 1.5, 0.3],
  ["footnote", "Arial", 11, 3.5, 1.6, 0.4],
  ["footnote", "Arial", 12, 3.8, 1.8, 0.4],
  ["footnote", "Arial", 18, 5.7, 2.7, 0.6],
  ["footnote", "Times New Roman", 10, 2.9, 1.5, 0.3],
  ["footnote", "Times New Roman", 11, 3.1, 1.6, 0.4],
  ["footnote", "Times New Roman", 12, 3.4, 1.8, 0.4],
  ["footnote", "Times New Roman", 18, 5.2, 2.7, 0.6],
  ["footnote", "Courier New", 10, 3.4, 1.3, 0.4],
  ["footnote", "Courier New", 11, 3.8, 1.5, 0.4],
  ["footnote", "Courier New", 12, 4.1, 1.6, 0.5],
  ["footnote", "Courier New", 18, 6.2, 2.4, 0.7],
  ["endnote", "Arial", 10, 1.2, 1.5, 0.3],
  ["endnote", "Arial", 11, 1.4, 1.6, 0.4],
  ["endnote", "Arial", 12, 1.5, 1.8, 0.4],
  ["endnote", "Arial", 18, 2.3, 2.7, 0.6],
  ["endnote", "Times New Roman", 10, 1.6, 1.5, 0.3],
  ["endnote", "Times New Roman", 11, 1.7, 1.6, 0.4],
  ["endnote", "Times New Roman", 12, 1.9, 1.8, 0.4],
  ["endnote", "Times New Roman", 18, 2.8, 2.7, 0.6],
  ["endnote", "Courier New", 10, 3.4, 1.3, 0.4],
  ["endnote", "Courier New", 11, 3.8, 1.5, 0.4],
  ["endnote", "Courier New", 12, 4.1, 1.6, 0.5],
  ["endnote", "Courier New", 18, 6.2, 2.4, 0.7],
] as const) it(`${kind} ${family} ${size}pt anchor strike device span (${route})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>`;
  const definitions = style("Dedicated", `${kind} reference`, properties + on);
  const input = fixture(kind, definitions, "", "", family, size);
  const actual = (await convert(input, route)).getPage(0).evaluateDisplayList();
  const plain = (await convert(fixture(kind, style("Dedicated", `${kind} reference`, properties + off), "", "", family, size), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(actual.glyphs, plain.glyphs, "strike preserves glyph paint and advances");
  const anchor = actual.glyphs[10]!;
  const strokes = actual.paths.filter(path => {
    const [start, end] = path.segments;
    return start?.kind === "move" && end?.kind === "line" && Math.abs(start.x - anchor.matrix[4]) < 1e-6
      && start.y > anchor.baselineY && start.y < anchor.baselineY + anchor.fontSize / 2;
  });
  assert.equal(strokes.length, 1);
  const stroke = strokes[0]!, [start, end] = stroke.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(end.x - start.x - width) < 1e-6, `strike width ${end.x - start.x}, expected ${width}`);
  assert.equal(start.y, end.y);
  assert.ok(Math.abs(start.y - anchor.baselineY - rise) < 1e-6);
  assert.equal(stroke.strokeWidth, thickness);
});
