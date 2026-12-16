import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStoredZipArchive, sofficeCommands } from "../../src/commands/soffice/index.js";

for (const [property, size] of [['fo:font-size="150%"', 27], ['style:font-size-rel="4pt"', 22]] as const)
test(`bundled soffice resolves named ODT ${property} sizes and absolute resets`, async () => {
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Derived"/><style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Derived"><style:text-properties fo:font-size="18pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Child">Abc Def</text:p><text:p text:style-name="Reset">Abc Def</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:style><style:style style:name="Derived" style:family="paragraph" style:parent-style-name="Base"><style:text-properties ${property}/></style:style></office:styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await shell.exec("soffice --headless --convert-to pdf /input.odt");
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Abc DefAbc Def");
    assert.deepEqual(glyphs.map(glyph => glyph.fontSize), [...Array<number>(7).fill(size), ...Array<number>(7).fill(18)]);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await shell.dispose(); await fs.destroy();}
});
