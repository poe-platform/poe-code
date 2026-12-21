import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import recorded from "./fixtures/odt-right-width/wasm.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(expected: typeof recorded[number], margin: number) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" style:master-page-name="Standard"><style:paragraph-properties fo:text-align="${expected.alignment}" fo:margin-right="${margin}pt"/><style:text-properties fo:font-family="${expected.family}" fo:font-size="${expected.size}pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">${expected.text}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"/></office:master-styles></office:document-styles>`)
  });
}

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No terminal whitespace.
// The margin variants are whole-twip arithmetic controls, not new recordings.
for (const route of ["command", "sync"] as const) for (const expected of recorded)
for (const margin of expected.family === "Times New Roman" && expected.size === 12 && expected.alignment === "right" && expected.text === "nine ten." ? [119.9, 120, 120.1] : [120])
it(`${route} ${expected.family} ${expected.size}pt ${expected.alignment} ${JSON.stringify(expected.text)} at margin ${margin}`, async () => {
  const input = document(expected, margin), previous = encode("previous PDF");
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.odt", input.slice()], ["/input.pdf", previous]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      output = await readFuseFile(fs, "/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), {glyphs, paths, images} = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(paths.length, 0); assert.equal(images.length, 0);
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.text);
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), expected.font); assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(glyph.baselineY - (792 - expected.y)) < 0.001);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x[index]! + margin - 120) < 0.001,
      `glyph ${index}: ${glyph.matrix[4]} != ${expected.x[index]! - margin + 120}`);
  }
});
