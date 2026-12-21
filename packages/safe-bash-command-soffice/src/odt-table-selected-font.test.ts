import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-table-selected-font/wasm.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const content = readFileSync(new URL("./fixtures/odt-table-selected-font/content.xml", import.meta.url), "utf8");
const styles = readFileSync(new URL("./fixtures/odt-table-selected-font/styles.xml", import.meta.url));

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. All glyph
// origins, faces and device sizes come from actual WASM PDFs, not a diagnostic
// implementation. No live oracle is run by tests.
for (const sample of reference)
it(`aligns selected ODT Times New Roman ${sample.size}pt ${sample.alignment} ${sample.mode}`, async () => {
  const xml = content.replaceAll('fo:font-size="12pt"', `fo:font-size="${sample.size}pt"`)
    .replaceAll('fo:font-style="normal"', `fo:font-style="${sample.mode === "plain" ? "normal" : "italic"}"`)
    .replace('fo:text-align="left"', `fo:text-align="${sample.alignment}"`)
    .replace("</office:automatic-styles>", '<style:style style:name="Tail" style:family="text"><style:text-properties fo:font-style="normal"/></style:style></office:automatic-styles>')
    .replace("AV jolt Test", sample.mode === "normal-tail" ? 'AV jolt <text:span text:style-name="Tail">Test</text:span>' : "AV jolt Test");
  const input = createStoredZipArchive({"mimetype": encode("application/vnd.oasis.opendocument.text"), "content.xml": encode(xml), "styles.xml": styles});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.equal(page.paths.length, 0);
    assert.equal(page.glyphs.map(g => g.unicode).join(""), "AV jolt Test");
    for (const [index, glyph] of page.glyphs.entries()) {
      assert.equal(glyph.fontName, sample.fonts[index]);
      assert.ok(Math.abs(glyph.fontSize - sample.height) < 0.00001);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.0001);
      assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]} versus ${sample.x[index]}`);
    }
  } finally {await fs.destroy();}
});
