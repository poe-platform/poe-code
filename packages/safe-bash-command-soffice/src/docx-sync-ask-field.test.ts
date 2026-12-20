import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import references from "./fixtures/docx-hidden-field-boundaries.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(input, original);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual([...files.keys()], ["/input.docx", "/output/input.pdf"]);
  return PdfDocument.load(files.get("/output/input.pdf")!);
}

// Same input XML as the recorded actual Matbee 2.7.2 WASM PDFs, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Reuse their compact records and unchanged package parts; no live oracle.
const source = readFileSync(new URL("./fixtures/docx-odt-ask-field/hidden-body-simple.docx", import.meta.url));
for (const reference of references.filter(reference => !reference.name.startsWith("set-")))
it(`sync PDF preserves recorded ASK layout and literal controls: ${reference.name}`, () => {
  const parts = readZipArchiveEntries(source);
  parts.set("word/document.xml", encode(reference.xml));
  const pdf = convert(createStoredZipArchive(Object.fromEntries(parts)));
  assert.equal(pdf.pageCount, reference.pages.length);
  for (const [index, expected] of reference.pages.entries()) {
    const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.text);
    for (const [i, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName, "LiberationSans");
      assert.equal(glyph.fontSize, 12);
      assert.ok(Math.abs(glyph.matrix[4] - expected.x[i]!) < 0.0001,
        `page ${index + 1} glyph ${i}: x=${glyph.matrix[4]}, expected ${expected.x[i]}`);
      assert.ok(Math.abs(glyph.matrix[5] - (792 - expected.y[i]!)) < 0.0001);
    }
  }
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\t", "&#9;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 2))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(2))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}

for (const complex of [false, true]) it(`sync ASK uses instruction identity and preserves following styles and fields (${complex})`, () => {
  const visible = run("Grace Hopper|", '<w:b/><w:color w:val="FF0000"/>')
    + field('FILLIN "Prompt"', run("Grace Hopper|", '<w:i/><w:color w:val="0000FF"/>'), complex)
    + field("REF Unknown", run("Cached reference|"), complex)
    + field("PAGE", run("99"), complex) + run("|") + field("NUMPAGES", run("99"), complex);
  const hidden = field('aSk "Customer" "Prompt" \\d "Default"', run("Grace ", '<w:i/><w:sz w:val="60"/>')
    + '<w:r><w:tab/><w:br w:type="page"/></w:r>' + run("Hopper", "<w:b/>"), complex)
    + field('ASK Customer "Empty"', "", complex);
  const expected = convert(document(visible)), actual = convert(document(hidden + visible));
  assert.equal(actual.pageCount, 1);
  const glyphs = actual.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Grace Hopper|Grace Hopper|Cached reference|1|1");
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.color, g.matrix]),
    expected.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.color, g.matrix]));
  assert.ok(glyphs[0]!.fontName.includes("Bold"));
  assert.deepEqual(glyphs[0]!.color, {r: 1, g: 0, b: 0});
  assert.ok(glyphs[13]!.fontName.includes("Italic"));
  assert.deepEqual(glyphs[13]!.color, {r: 0, g: 0, b: 1});
});

for (const complex of [false, true]) it(`sync ASK respects instruction bounds and leaves unsupported caches visible (${complex})`, () => {
  const unsupported = ['ASK', 'ASKING Customer', 'ASK "" "Prompt"', 'ASK "Customer Name" "Prompt"', 'ASK Customer'.padEnd(257)];
  const body = unsupported.map(instruction => field(instruction, run("Cache|"), complex)).join("")
    + field('ASK Customer'.padEnd(256), run("Hidden"), complex)
    + field('ASK Customer "Large"', run("é🙂".repeat(4096)), complex) + run("After|")
    + field("PAGE", run("99"), complex);
  const pdf = convert(document(body));
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Cache|".repeat(unsupported.length) + "After|1");
});

it("sync ASK conversion failure preserves the source and previous output", () => {
  const input = document(field('ASK Customer "Prompt"', run("Hidden"), true)
    + '<w:r><w:rPr><w:sz w:val="invalid"/></w:rPr><w:t>After</w:t></w:r>');
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/output/input.pdf", previous]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Error: conversion failed:"), result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual([...files], [["/input.docx", original], ["/output/input.pdf", previous]]);
});

for (const complex of [false, true]) for (const kind of ["ASK", "SET"]) it(`sync hidden ${kind} preserves style, tab, wrap and page boundaries (${complex})`, () => {
  const marker = field(`${kind} Customer "Value"`, run("Hidden", '<w:i/><w:sz w:val="60"/>'), complex);
  const render = (hidden: string) => {
    const body = run("Before") + hidden + run("After several words that wrap onto another line", "<w:b/>")
      + hidden + '<w:r><w:tab/><w:t>Tab</w:t><w:br/></w:r>' + hidden + run("Next line")
      + '<w:r><w:br w:type="page"/></w:r>' + hidden + run("Next page");
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p>`
      + '<w:sectPr><w:pgSz w:w="5000" w:h="12000"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr></w:body></w:document>';
    return convert(createStoredZipArchive({"word/document.xml": encode(xml)}));
  };
  const expected = render(""), actual = render(marker);
  assert.equal(actual.pageCount, 2);
  for (let page = 0; page < actual.pageCount; page++) {
    const glyphs = actual.getPage(page).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]),
      expected.getPage(page).evaluateDisplayList().glyphs.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]));
    if (page === 0) assert.ok(new Set(glyphs.map(g => g.matrix[5])).size >= 3);
  }
});
