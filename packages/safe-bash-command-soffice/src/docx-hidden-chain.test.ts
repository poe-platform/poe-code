import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import geometry from "./fixtures/docx-hidden-chain/geometry.json" with {type: "json"};
import { it } from "node:test";
import { parseXml } from "@poe-code/safe-fs/xml";
import { docxStyleFonts } from "./docx-style-fonts.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const hidden = (value: number | null) => value === null ? "" : `<w:vanish w:val="${value}"/>`;
const style = (kind: string, id: string, base: string, value: number | null) => `<w:style w:type="${kind}" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${hidden(value)}</w:rPr></w:style>`;
// Recorded LibreOffice WASM 2.7.2 controls: nearest authored hidden in each style chain,
// with a separate toggle between paragraph and character layers.
const cases: {name: string; styles: string; paragraph: string; character: string; direct: number | null; expected: number; defaults?: number; marker?: number | null}[] = [];
for (const kind of ["character", "paragraph"]) {
  for (const [parent, child, deep, expected] of [
    [0, 0, false, 0], [0, 1, false, 1], [1, 0, false, 0], [1, 1, false, 1],
    [0, null, false, 0], [1, null, false, 1], [1, 0, true, 0], [1, 1, true, 1]
  ] as const) cases.push({
    name: `${kind} parent=${parent} child=${child} empty leaf=${deep}`,
    styles: style(kind, "Parent", "", parent) + style(kind, "Child", "Parent", child) + (deep ? style(kind, "Leaf", "Child", null) : ""),
    paragraph: kind === "paragraph" ? deep ? "Leaf" : "Child" : "",
    character: kind === "character" ? deep ? "Leaf" : "Child" : "", direct: null, expected
  });
}
for (const kind of ["character", "paragraph"]) for (const child of [0, 1]) for (const direct of [0, 1]) cases.push({
  name: `${kind} parent=1 child=${child} direct=${direct}`, styles: style(kind, "Parent", "", 1) + style(kind, "Child", "Parent", child),
  paragraph: kind === "paragraph" ? "Child" : "", character: kind === "character" ? "Child" : "", direct, expected: direct
});
for (const direct of [null, 0, 1]) cases.push({
  name: `cross-layer direct=${direct}`, styles: style("paragraph", "Paragraph", "", 1) + style("character", "Character", "", 1),
  paragraph: "Paragraph", character: "Character", direct, expected: direct ?? 0
});
for (const direct of [0, 1]) cases.push({name: `direct control=${direct}`, styles: "", paragraph: "", character: "", direct, expected: direct});
// Recorded WASM controls: explicit paragraph hidden replaces the document default;
// character true toggles that state, while authored false makes the run visible.
for (const defaults of [0, 1]) for (const [paragraph, character, expected] of [[0, null, 0], [0, 0, 0], [0, 1, 1], [1, null, 1], [1, 0, 0], [1, 1, 0]] as const) cases.push({
  name: `default=${defaults} paragraph=${paragraph} character=${character}`, defaults,
  styles: style("paragraph", "Paragraph", "", paragraph) + style("character", "Character", "", character),
  paragraph: "Paragraph", character: character === null ? "" : "Character", direct: null, expected
});
for (const paragraph of [0, 1]) for (const character of [0, 1]) for (const direct of [0, 1]) cases.push({
  name: `default=1 paragraph=${paragraph} character=${character} direct=${direct}`, defaults: 1,
  styles: style("paragraph", "Paragraph", "", paragraph) + style("character", "Character", "", character),
  paragraph: "Paragraph", character: "Character", direct, expected: direct
});
for (const direct of [0, 1]) cases.push({name: `default=1 direct control=${direct}`, defaults: 1, styles: "", paragraph: "", character: "", direct, expected: direct});
for (const expected of [0, 1]) cases.push({
  name: `default=1 inherited paragraph=${expected}`, defaults: 1,
  styles: style("paragraph", "Parent", "", expected) + style("paragraph", "Leaf", "Parent", null),
  paragraph: "Leaf", character: "", direct: null, expected
});
// Recorded LibreOffice WASM 2.7.2: docDefaults alone does not hide text,
// but still supplies the state toggled by an authored character-style vanish.
for (const defaults of [0, 1]) for (const paragraph of ["", "Normal", "Custom", "BasedNormal"]) cases.push({
  name: `default-only=${defaults} paragraph=${paragraph || "omitted"}`, defaults, marker: null,
  styles: '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"/>'
    + style("paragraph", "Custom", "", null) + style("paragraph", "BasedNormal", "Normal", null),
  paragraph, character: "", direct: null, expected: 0
});
for (const defaults of [0, 1]) for (const character of [null, 0, 1]) cases.push({
  name: `default-only=${defaults} character=${character}`, defaults, marker: null,
  styles: style("character", "Character", "", character), paragraph: "", character: "Character", direct: null,
  expected: character === 1 && defaults === 0 ? 1 : 0
});
for (const marker of [0, 1]) cases.push({
  name: `default-only=1 marker=${marker}`, defaults: 1, marker,
  styles: "", paragraph: "", character: "", direct: null, expected: 0
});
// An authored character false resets paragraph hidden, including through basedOn;
// paragraph-marker hidden does not participate in run visibility.
for (const marker of [null, 0, 1]) cases.push({
  name: `paragraph=1 inherited character=0 marker=${marker}`, marker,
  styles: style("paragraph", "Paragraph", "", 1) + style("character", "Parent", "", 1)
    + style("character", "Reset", "Parent", 0) + style("character", "Leaf", "Reset", null),
  paragraph: "Paragraph", character: "Leaf", direct: null, expected: 0
});
// Suppress the independent hidden-paragraph dotted default to isolate visibility.
// Direct-property controls keep the same named-style boundaries and override only hidden.
function fixture(test: typeof cases[number], control = false) {
  const encode = (text: string) => new TextEncoder().encode(text);
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr>${test.paragraph ? `<w:pStyle w:val="${test.paragraph}"/>` : ""}<w:rPr>${hidden(test.marker === undefined ? 0 : test.marker)}</w:rPr></w:pPr><w:r><w:rPr><w:u w:val="none"/><w:vanish w:val="0"/></w:rPr><w:t>Before</w:t></w:r><w:r><w:rPr><w:u w:val="none"/>${test.character ? `<w:rStyle w:val="${test.character}"/>` : ""}${hidden(control ? test.expected : test.direct)}</w:rPr><w:t>Mix Ab12</w:t></w:r><w:r><w:rPr><w:u w:val="none"/><w:vanish w:val="0"/></w:rPr><w:t>After</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${test.defaults === undefined ? "" : `<w:docDefaults><w:rPrDefault><w:rPr>${hidden(test.defaults)}</w:rPr></w:rPrDefault></w:docDefaults>`}${test.styles}</w:styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    output = await readFuseFile(fs, "/input.pdf");
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}
for (const route of ["command", "sync"] as const) for (const test of cases) it(`resolves hidden ${test.name} (${route})`, async () => {
  const actual = await convert(fixture(test), route);
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), test.expected ? "BeforeAfter" : "BeforeMix Ab12After");
  const control = await convert(fixture(test, true), route);
  const recorded = geometry.cases.find(sample => sample.name === test.name);
  if (!recorded) assert.deepEqual(actual, control, "matches direct formatting glyphs, origins and geometry");
  else {
    // Writer preserves different portion boundaries for inherited and direct
    // visibility. Compare their independently recorded origins, not each other.
    const paint = (display: typeof actual) => display.glyphs.map(glyph => ({unicode: glyph.unicode,
      charCode: glyph.charCode, fontName: glyph.fontName, fontSize: glyph.fontSize,
      color: glyph.color, advanceWidth: +glyph.advanceWidth.toFixed(9), renderMode: glyph.renderMode}));
    assert.deepEqual(paint(actual), paint(control));
    assert.deepEqual([actual.paths, actual.images, actual.annotations], [control.paths, control.images, control.annotations]);
    for (const [display, expected, direct] of [[actual, recorded.inherited, false], [control, recorded.control, true]] as const) {
      assert.equal(createHash("sha256").update(fixture(test, direct)).digest("hex"), expected.inputSha256);
      assert.deepEqual(display.glyphs.map(glyph => glyph.unicode), expected.glyphs.map(glyph => glyph.unicode));
      for (const [index, glyph] of display.glyphs.entries()) {
        const wanted = expected.glyphs[index]!;
        assert.equal(glyph.fontSize, wanted.size);
        assert.ok(glyph.fontName?.includes(wanted.font.split("+").at(-1)!), "recorded font family");
        assert.ok(Math.abs(glyph.matrix[4]! - wanted.x) < 0.1, "recorded horizontal origin within PDF device rounding");
        assert.ok(Math.abs(glyph.baselineY - wanted.y) < 0.001, "recorded baseline");
      }
    }
  }
});
for (const route of ["file", "async"] as const) it(`preserves resolved hidden chains through ${route}`, async () => {
  for (const index of [7, 15, cases.length - 4, cases.length - 2, cases.length - 1]) {
    const input = fixture(cases[index]!);
    assert.deepEqual(await convert(input, route), await convert(input, "command"));
  }
});

for (const test of cases) it(`resolves hidden ${test.name} (style API)`, () => {
  const resolve = docxStyleFonts(new TextEncoder().encode(`<w:styles xmlns:w="${namespace}">${test.defaults === undefined ? "" : `<w:docDefaults><w:rPrDefault><w:rPr>${hidden(test.defaults)}</w:rPr></w:rPrDefault></w:docDefaults>`}${test.styles}</w:styles>`), true);
  const paragraph = parseXml(`<w:p xmlns:w="${namespace}"><w:pPr><w:pStyle w:val="${test.paragraph}"/></w:pPr><w:r><w:rPr><w:rStyle w:val="${test.character}"/>${hidden(test.direct)}</w:rPr></w:r></w:p>`);
  assert.equal(resolve(paragraph, paragraph.children[1]!).hidden, !!test.expected);
});
