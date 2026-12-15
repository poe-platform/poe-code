import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const style = (id: string, name: string, properties = "", base = "") =>
  `<w:style w:type="character" w:styleId="${id}"><w:name w:val="${name}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", definitions = "", anchor = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:rPr>${anchor}</w:rPr><w:t>BEFORE</w:t><w:${kind}Reference w:id="1"/><w:t>AFTER</w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:rPr><w:color w:val="00FF00"/></w:rPr><w:${kind}Ref/></w:r><w:r><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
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

// Recorded Matbee LibreOffice WASM 2.7.2: an explicit canonical anchor color
// overrides the run; a missing color property leaves the normal fallback intact.
const red = '<w:color w:val="FF0000"/>', blue = '<w:color w:val="0000FF"/>', auto = '<w:color w:val="auto"/>';
const colors = {black: {r: 0, g: 0, b: 0}, red: {r: 1, g: 0, b: 0}, blue: {r: 0, g: 0, b: 1}, green: {r: 0, g: 1, b: 0}};
for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const) {
  it(`${kind} dedicated anchor color precedence (${route})`, async t => {
    const canonical = `${kind} reference`, binding = '<w:rStyle w:val="ParityColor"/>';
    const dedicated = style("ParityColor", canonical, red);
    const control = (await convert(fixture(kind), route)).getPage(0).evaluateDisplayList();
    for (const [name, definitions, anchor, expected, surrounding] of [
      ["plain", "", "", "black", "black"],
      ["unbound red", dedicated, "", "red", "black"],
      ["bound red", dedicated, binding, "red", "red"],
      ["unbound blue", style("ParityColor", canonical, blue), "", "blue", "black"],
      ["red overrides direct blue", dedicated, blue, "red", "blue"],
      ["bound red overrides direct blue", dedicated, binding + blue, "red", "blue"],
      ["auto overrides direct blue", style("ParityColor", canonical, auto), blue, "black", "blue"],
      ["bound auto overrides direct blue", style("ParityColor", canonical, auto), binding + blue, "black", "blue"],
      ["unbound auto", style("ParityColor", canonical, auto), "", "black", "black"],
      ["bound auto", style("ParityColor", canonical, auto), binding, "black", "black"],
      ["no style direct blue", "", blue, "blue", "blue"],
      ["missing color direct blue", style("ParityColor", canonical), blue, "blue", "blue"],
      ["missing color plain", style("ParityColor", canonical), "", "black", "black"],
      ["unrecognized name", style("ParityColor", "Custom reference", red), "", "black", "black"],
      ["built-in ID only", style(kind === "footnote" ? "FootnoteReference" : "EndnoteReference", "Custom", red), blue, "blue", "blue"],
      ["wrong note kind", style("ParityColor", kind === "footnote" ? "endnote reference" : "footnote reference", red), blue, "blue", "blue"],
      ["Title Case", style("ParityColor", kind === "footnote" ? "Footnote Reference" : "Endnote Reference", red), blue, "red", "blue"],
      ["auto resets inherited red", style("Base", "Base", red) + style("ParityColor", canonical, auto, "Base"), blue, "black", "blue"]
    ] as const) await t.test(name, async () => {
      const pdf = await convert(fixture(kind, definitions, anchor), route);
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      const marker = kind === "footnote" ? "1" : "i";
      assert.equal(display.glyphs.map(g => g.unicode).join(""), `BodyBEFORE${marker}AFTER${marker}NOTE`);
      for (const [index, glyph] of display.glyphs.entries()) {
        const expectedColor = index === 10 ? expected : index === 16 ? "green" : index >= 4 && index < 16 ? surrounding : "black";
        assert.deepEqual(glyph.color, colors[expectedColor], `color at ${index}: ${glyph.unicode}`);
      }
      for (const [index, glyph] of display.glyphs.entries()) {
        const baseline = control.glyphs[index]!;
        assert.equal(glyph.fontName, baseline.fontName);
        assert.equal(glyph.fontSize, baseline.fontSize);
        assert.ok(Math.abs(glyph.advanceWidth - baseline.advanceWidth) < 0.02);
        glyph.matrix.forEach((value, i) => assert.ok(Math.abs(value - baseline.matrix[i]!) < 0.02, "paint boundaries preserve geometry within PDF rounding"));
      }
      assert.deepEqual(display.paths, control.paths, "separators are unchanged");
    });
  });
}
for (const kind of ["footnote", "endnote"] as const) for (const route of ["async", "file"] as const)
it(`${kind} dedicated anchor color through ${route}`, async () => {
  const glyphs = (await convert(fixture(kind, style("ParityColor", `${kind} reference`, red), blue), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs[10]!.color, colors.red);
  assert.deepEqual(glyphs[9]!.color, colors.blue);
  assert.deepEqual(glyphs[11]!.color, colors.blue);
  assert.deepEqual(glyphs[16]!.color, colors.green, "authored note-body label RGB remains supported");
});
