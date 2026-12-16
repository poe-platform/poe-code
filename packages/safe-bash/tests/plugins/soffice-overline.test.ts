import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStoredZipArchive, sofficeCommands } from "../../src/commands/soffice/index.js";

test("bundled soffice preserves Writer overlines and explicit none resets", async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Bold" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="auto"/></style:style><style:style style:name="Reset" style:family="text"><style:text-properties style:text-overline-style="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Bold">Bold</text:p><text:p text:style-name="Bold"><text:span text:style-name="Reset">Reset</text:span></text:p></office:text></office:body></office:document-content>')
  });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await shell.exec("soffice --headless --convert-to pdf /input.odt");
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "BoldReset");
    assert.ok(page.glyphs.every(glyph => glyph.color.r === 52 / 255 && glyph.color.g === 102 / 255 && glyph.color.b === 163 / 255), "glyphs stay blue");
    assert.equal(page.paths.length, 1);
    assert.equal(page.paths[0]!.strokeWidth, 1);
    const start = page.paths[0]!.segments[0]!;
    assert.equal(start.kind, "move");
    if (start.kind === "move") assert.ok(Math.abs(start.y - page.glyphs[0]!.baselineY - 15.2) < 0.001);
    assert.deepEqual(page.paths[0]!.strokeColor, page.glyphs[0]!.color);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await shell.dispose(); await fs.destroy();}
});
