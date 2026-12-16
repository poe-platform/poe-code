import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStoredZipArchive, sofficeCommands } from "../../src/commands/soffice/index.js";

test("bundled soffice honors automatic ODT pair kerning and span resets", async () => {
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties style:letter-kerning="true" fo:font-family="Arial" fo:font-size="18pt"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:letter-kerning="false"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">AV<text:span text:style-name="Off">AV</text:span>AV</text:p></office:text></office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await shell.exec("soffice --headless --convert-to pdf /input.odt");
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "AVAVAV");
    const plainAdvance = glyphs[3]!.matrix[4] - glyphs[2]!.matrix[4];
    // LibreOffice WASM 2.7.2: enabled AV advances 1.314pt less at 18pt.
    for (const start of [0, 4]) {
      const advance = glyphs[start + 1]!.matrix[4] - glyphs[start]!.matrix[4];
      assert.ok(Math.abs(advance - plainAdvance + 1.314) < 0.04);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await shell.dispose(); await fs.destroy();}
});
