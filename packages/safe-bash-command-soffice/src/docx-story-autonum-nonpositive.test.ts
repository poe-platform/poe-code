import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-story-autonum-nonpositive/expected.json" with {type: "json"};
import arabicReferences from "./fixtures/docx-story-autonum-nonpositive/negative-arabic.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Actual direct PDFs paint 0/-1/1 as blank/blank/I in the original story
// on both pages. Decimal caches 0/-1/1 paint 0/0/1. Origins, glyph advances
// and 144-DPI RGBA hashes come from those PDFs, rendered with the pinned
// pdf-ast version; no live oracle runs in CI.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl::handleAutoNum attaches AutoNr and lcl_ParseNumberingType
// maps the case-sensitive ROMAN and roman switches. SwSetExpField::SetValue
// uses FormatNumber; DefaultNumberingProvider::makeNumberingString rejects
// nonpositive values. This is not exact-build attestation.
for (const reference of [...references, ...arabicReferences])
for (const format of ["pdf", "odt", "rtf", "txt"])
it(`keeps recorded nonpositive story fields (${reference.name}, ${format})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-autonum-nonpositive/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const output = await readFuseFile(fs, `/output/source.${format}`);
    if (format === "pdf") {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 2);
      for (const [index, expected] of reference.pages.entries()) {
        const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
        assert.equal(page.width, 612); assert.equal(page.height, 792);
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
        assert.equal(glyphs.length, expected.origins.length);
        if ("pixels144DpiSHA256" in expected)
          assert.equal(createHash("sha256").update(decodePngImage(page.renderToPng({scale: 2})).data).digest("hex"), expected.pixels144DpiSHA256);
        for (const [at, glyph] of glyphs.entries()) {
          const [x, y] = expected.origins[at]!;
          assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.0001, `glyph ${at}: x=${glyph.matrix[4]}, expected ${x}`);
          assert.ok(Math.abs(page.height - glyph.baselineY - y!) < 0.0001, `glyph ${at}: unchanged baseline`);
          if ("advances" in expected && Array.isArray(expected.advances))
            assert.ok(Math.abs(glyph.advanceWidth - expected.advances[at]!) < 0.0001, `glyph ${at}: recorded width`);
          assert.equal(glyph.fontName, "LiberationSans"); assert.equal(glyph.fontSize, 12);
          assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
        }
      }
    } else if (format === "odt") {
      const parts = readZipArchiveEntries(output);
      const nodes = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
      const story = nodes.find(node => node.name === `style:${reference.name.startsWith("header") ? "header" : "footer"}`)!;
      assert.deepEqual([...elements(story)].filter(node => node.name === "text:sequence").map(node =>
        [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format"), node.content]),
      [0, -1, 1].map(value => ["AutoNr", `ooow:${value}`, reference.name.endsWith("Arabic") ? "1" : reference.name.endsWith("roman") ? "i" : "I", []]));
      assert.equal([...elements(parseXml(decode(parts.get("content.xml"))))].filter(node => node.name === "text:sequence").length, 0);
    } else if (format === "rtf") {
      const rtf = decode(output), instruction = `{\\*\\fldinst SEQ AutoNr \\\\* ${reference.name.endsWith("Arabic") ? "ARABIC" : reference.name.endsWith("roman") ? "roman" : "ROMAN"}}`;
      assert.equal(rtf.split(instruction).length - 1, 3);
      assert.equal(rtf.split('{\\fldrslt {\\plain\\kerning0\\cf0\\f1\\fs24\\expndtw0 }}').length - 1, 3);
      assert.ok(rtf.includes(`{\\${reference.name.startsWith("header") ? "header" : "footer"}`));
    } else assert.deepEqual(output, new TextEncoder().encode("\ufeffBody page one.\nBody page two.\n"));
  } finally {await fs.destroy();}
});

// Derived lowercase controls use the shared Roman formatter; only uppercase
// nonpositive story PDFs above have an independently recorded WASM reference.
for (const reference of references) for (const format of ["ROMAN", "roman"])
it(`keeps split signed Roman caches and field boundaries (${reference.name}, ${format})`, async () => {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-autonum-nonpositive/${reference.name}.docx`, import.meta.url))));
  const path = `word/parity-${reference.name.startsWith("header") ? "header" : "footer"}.xml`;
  const story = decode(entries.get(path)).replaceAll("ROMAN", format);
  const boundary = '</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">';
  const glyphs = [];
  for (const split of [false, true]) {
    entries.set(path, new TextEncoder().encode(split ? story.replace(">-1</w:t>", `>-${boundary}0${boundary}1</w:t>`).replace(">0</w:t>", ">-0</w:t>") : story));
    const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(entries))]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/source.pdf")!);
    assert.equal(pdf.pageCount, 2);
    glyphs.push(Array.from({length: 2}, (_,index) => pdf.getPage(index).evaluateDisplayList().glyphs));
  }
  assert.deepEqual(glyphs[1], glyphs[0]);
  for (const [index, page] of glyphs[0]!.entries()) {
    assert.equal(page.map(glyph => glyph.unicode).join(""), reference.pages[index]!.text.replace("I End", `${format === "ROMAN" ? "I" : "i"} End`));
    assert.ok(page.every(glyph => glyph.fontName === "LiberationSans" && glyph.fontSize === 12));
  }
});

for (const format of ["ROMAN", "Arabic"])
it(`bounds retained ${format} story caches before normalization`, async () => {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-autonum-nonpositive/header-simple-${format}.docx`, import.meta.url))));
  const path = "word/parity-header.xml", story = decode(entries.get(path)), saved = new TextEncoder().encode("previous PDF");
  entries.set(path, new TextEncoder().encode(story.replace(">0</w:t>", `>${"0".repeat(16385)}</w:t>`)));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("does not fit on the page"), result.stderr);
  assert.deepEqual([...files], [["/source.docx", input], ["/source.pdf", saved]]);
});

// Bare decimal fields share this display path; these are derived controls.
// The independently recorded decimal reference uses the explicit Arabic switch.
for (const reference of arabicReferences) for (const explicit of [true, false])
it(`keeps split negative decimal story caches and field boundaries (${reference.name}, ${explicit})`, async () => {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-autonum-nonpositive/${reference.name}.docx`, import.meta.url))));
  const path = `word/parity-${reference.name.startsWith("header") ? "header" : "footer"}.xml`;
  const story = decode(entries.get(path));
  const boundary = '</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">';
  const split = story.replace(">-1</w:t>", `>-${boundary}0${boundary}1</w:t>`);
  entries.set(path, new TextEncoder().encode(explicit ? split : split.replaceAll(" \\* Arabic", "")));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (const [index, expected] of reference.pages.entries()) {
    const page = pdf.getPage(index);
    assert.equal(page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), expected.text);
    assert.equal(createHash("sha256").update(decodePngImage(page.renderToPng({scale: 2})).data).digest("hex"), expected.pixels144DpiSHA256);
  }
});
