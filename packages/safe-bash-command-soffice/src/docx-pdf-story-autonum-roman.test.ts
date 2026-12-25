import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import references from "./fixtures/docx-pdf-story-autonum-roman/expected.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Actual direct PDFs repeat XCI/XCII/XCIII or xci/xcii/xciii in the original story
// on both pages. Origins and 144-DPI RGBA hashes come from those PDFs, rendered
// with the pinned pdf-ast version; no live oracle runs in CI.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl::handleAutoNum attaches AutoNr and lcl_ParseNumberingType
// maps the case-sensitive ROMAN and roman switches. This is not exact-build attestation.
for (const reference of references)
for (const format of ["pdf", "odt", "rtf", "txt"])
it(`keeps recorded Roman story fields (${reference.name}, ${format})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-story-autonum-roman/${reference.name}.docx`, import.meta.url)));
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
      [91, 92, 93].map(value => ["AutoNr", `ooow:${value}`, reference.name.endsWith("roman") ? "i" : "I", []]));
      assert.equal([...elements(parseXml(decode(parts.get("content.xml"))))].filter(node => node.name === "text:sequence").length, 0);
    } else if (format === "rtf") {
      const rtf = decode(output), instruction = `{\\*\\fldinst SEQ AutoNr \\\\* ${reference.name.endsWith("roman") ? "roman" : "ROMAN"}}`;
      assert.equal(rtf.split(instruction).length - 1, 3);
      assert.equal(rtf.split('{\\fldrslt {\\plain\\kerning0\\cf0\\f1\\fs24\\expndtw0 }}').length - 1, 3);
      assert.ok(rtf.includes(`{\\${reference.name.startsWith("header") ? "header" : "footer"}`));
    } else assert.deepEqual(output, new TextEncoder().encode("\ufeffBody page one.\nBody page two.\n"));
  } finally {await fs.destroy();}
});
