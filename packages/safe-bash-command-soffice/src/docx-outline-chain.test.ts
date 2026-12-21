import assert from "node:assert/strict";
import { it } from "node:test";
import { parseXml } from "@poe-code/safe-fs/xml";
import { docxStyleFonts } from "./docx-style-fonts.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const outline = (value: number | null) => value === null ? "" : `<w:outline w:val="${value}"/>`;
const style = (kind: string, id: string, base: string, value: number | null) => `<w:style w:type="${kind}" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${outline(value)}</w:rPr></w:style>`;
// Recorded LibreOffice WASM 2.7.2 controls: nearest authored outline in each chain,
// with a separate toggle between paragraph and character layers.
const cases: {name: string; styles: string; paragraph: string; character: string; direct: number | null; expected: number}[] = [];
for (const kind of ["paragraph", "character"]) {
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
for (const direct of [null, 0, 1]) cases.push({
  name: `cross-layer direct=${direct}`, styles: style("paragraph", "Paragraph", "", 1) + style("character", "Character", "", 1),
  paragraph: "Paragraph", character: "Character", direct, expected: direct ?? 0
});
for (const direct of [0, 1]) cases.push({name: `direct control=${direct}`, styles: "", paragraph: "", character: "", direct, expected: direct});
// Recorded LibreOffice WASM 2.7.2 controls across Arial, Times New Roman and
// Courier New: paragraph outline replaces the default; character false resets it.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const [fallback, paragraph, character, direct, expected] of [
  [0, null, null, null, 0], [0, 0, null, null, 0], [0, 1, null, null, 1],
  [1, null, null, null, 1], [1, 0, null, null, 0], [1, 1, null, null, 1],
  [0, 1, 0, null, 0], [1, null, 0, null, 0], [1, null, 1, null, 0],
  [0, 1, 1, null, 0], [1, 1, 1, null, 0],
  [0, null, null, 0, 0], [0, null, null, 1, 1],
  [1, 0, 1, 0, 0], [1, 0, 1, 1, 1], [1, 1, 1, 0, 0], [1, 1, 1, 1, 1]
] as const) cases.push({
  name: `${font} default=${fallback} paragraph=${paragraph} character=${character} direct=${direct}`,
  styles: `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}"/>${outline(fallback)}</w:rPr></w:rPrDefault></w:docDefaults>`
    + style("paragraph", "Parent", "", paragraph) + style("paragraph", "Paragraph", "Parent", null) + style("character", "Character", "", character),
  paragraph: "Paragraph", character: "Character", direct, expected
});
function fixture(test: typeof cases[number], control = false) {
  const encode = (text: string) => new TextEncoder().encode(text);
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr>${!control && test.paragraph ? `<w:pStyle w:val="${test.paragraph}"/>` : ""}</w:pPr><w:r><w:rPr>${!control && test.character ? `<w:rStyle w:val="${test.character}"/>` : ""}${outline(control ? test.expected : test.direct)}</w:rPr><w:t>Mix Ab12</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${test.styles}</w:styles>`)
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
for (const route of ["command", "sync"] as const) for (const test of cases) it(`resolves outline ${test.name} (${route})`, async () => {
  const actual = await convert(fixture(test), route);
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "Mix Ab12");
  assert.ok(actual.glyphs.every(glyph => (glyph.renderMode ?? 0) === (test.expected ? 2 : 0)));
  assert.deepEqual(actual, await convert(fixture(test, true), route), "matches direct formatting glyphs, origins and geometry");
});
for (const route of ["file", "async"] as const)
for (const test of [cases[7]!, ...cases.filter(test => test.name.startsWith("Arial default=1") && test.direct === null)]) it(`preserves resolved outline ${test.name} through ${route}`, async () => {
  const input = fixture(test);
  assert.deepEqual(await convert(input, route), await convert(input, "command"));
});

for (const test of cases) it(`resolves outline ${test.name} (style API)`, () => {
  const resolve = docxStyleFonts(new TextEncoder().encode(`<w:styles xmlns:w="${namespace}">${test.styles}</w:styles>`), true);
  const paragraph = parseXml(`<w:p xmlns:w="${namespace}"><w:pPr><w:pStyle w:val="${test.paragraph}"/></w:pPr><w:r><w:rPr><w:rStyle w:val="${test.character}"/>${outline(test.direct)}</w:rPr></w:r></w:p>`);
  assert.equal(resolve(paragraph, paragraph.children[1]!).outline, !!test.expected);
});
