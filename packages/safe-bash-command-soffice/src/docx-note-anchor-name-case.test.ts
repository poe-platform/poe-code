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
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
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

// Recorded LibreOffice WASM 2.7.2: anchor names ignore ASCII case, but
// generated note labels recognize only lowercase and Title Case aliases.
for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const) {
  for (const [property, xml] of [
    ["color", '<w:color w:val="FF0000"/>'],
    ["underline", '<w:u w:val="single"/>'],
    ["family", '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>'],
    ["size", '<w:sz w:val="32"/>']
  ] as const) it(`${kind} anchor name case: ${property} (${route})`, async t => {
    const canonical = `${kind} reference`, title = kind === "footnote" ? "Footnote Reference" : "Endnote Reference";
    const id = kind === "footnote" ? "FootnoteReference" : "EndnoteReference";
    const plain = (await convert(fixture(kind), route)).getPage(0).evaluateDisplayList();
    const recognized = (await convert(fixture(kind, style(id, canonical, xml)), route)).getPage(0).evaluateDisplayList();
    for (const [name, anchor, label] of [
      [canonical, true, true], [title, true, true], [canonical.toUpperCase(), true, false],
      [kind === "footnote" ? "fOoTnOtE rEfErEnCe" : "eNdNoTe ReFeReNcE", true, false],
      ["Custom reference", false, false], [` ${canonical}`, false, false], [`${canonical} `, false, false],
      [kind === "footnote" ? "ENDNOTE REFERENCE" : "FOOTNOTE REFERENCE", false, false],
      [canonical.replaceAll("e", "Ｅ"), false, false]
    ] as const) await t.test(name, async () => {
      const pdf = await convert(fixture(kind, style(id, name, xml)), route);
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0).evaluateDisplayList(), marker = kind === "footnote" ? "1" : "i";
      assert.equal(page.glyphs.map(g => g.unicode).join(""), `BodyBEFORE${marker}AFTER${marker}NOTE`);
      const body = anchor ? recognized : plain, notes = label ? recognized : plain;
      for (const [index, glyph] of page.glyphs.entries()) {
        const expected = index < 16 ? body.glyphs[index]! : notes.glyphs[index]!;
        assert.equal(glyph.fontName, expected.fontName);
        assert.equal(glyph.fontSize, expected.fontSize);
        assert.deepEqual(glyph.color, expected.color);
        assert.ok(Math.abs(glyph.advanceWidth - expected.advanceWidth) < 0.02);
        if (index < 16) glyph.matrix.forEach((value, i) => assert.ok(Math.abs(value - expected.matrix[i]!) < 0.02, "body layout follows anchor selection"));
      }
      for (const index of [10, 16]) {
        const decorations = (display: typeof page) => display.paths.filter(path => {
          const [start, end] = path.segments, glyph = display.glyphs[index]!;
          return start?.kind === "move" && end?.kind === "line" && Math.abs(start.x - glyph.matrix[4]) < 0.2 && end.x > glyph.matrix[4] && Math.abs(start.y - glyph.baselineY) < 3;
        });
        assert.equal(decorations(page).length, decorations(index === 10 ? body : notes).length);
      }
      assert.equal(page.glyphs[10]!.fontName, anchor && property === "family" ? "LiberationMono" : "LiberationSans");
      assert.equal(page.glyphs[10]!.fontSize, anchor && property === "size" ? 9.3 : 6.4);
      assert.deepEqual(page.glyphs[10]!.color, {r: anchor && property === "color" ? 1 : 0, g: 0, b: 0});
    });
  });
}
for (const route of ["async", "file"] as const) it(`anchor name case API parity (${route})`, async () => {
  const input = fixture("footnote", style("Dedicated", "FOOTNOTE REFERENCE", '<w:color w:val="FF0000"/>'));
  const actual = (await convert(input, route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(actual, (await convert(input, "command")).getPage(0).evaluateDisplayList());
  assert.deepEqual(actual.glyphs[10]!.color, {r: 1, g: 0, b: 0});
});
