import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStoredZipArchive, sofficeCommands } from "../../src/commands/soffice/index.js";

test("bundled soffice preserves Writer word-only underlines and explicit continuous resets", async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Bold" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-mode="skip-white-space"/></style:style><style:style style:name="Reset" style:family="text"><style:text-properties style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-mode="continuous"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Bold">Abc Def</text:p><text:p text:style-name="Bold"><text:span text:style-name="Reset">Abc Def</text:span></text:p></office:text></office:body></office:document-content>')
  });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await shell.exec("soffice --headless --convert-to pdf /input.odt");
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "Abc DefAbc Def");
    assert.ok(page.glyphs.every(glyph => glyph.color.r === 52 / 255 && glyph.color.g === 102 / 255 && glyph.color.b === 163 / 255), "glyphs stay blue");
    assert.equal(page.paths.length, 3);
    for (const [row, space] of page.glyphs.filter(glyph => glyph.unicode === " ").entries()) {
      const middle = space.matrix[4] + space.advanceWidth / 2;
      const crossing = page.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < space.baselineY && start.y > space.baselineY - 5;
      });
      assert.equal(crossing.length, row);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await shell.dispose(); await fs.destroy();}
});
