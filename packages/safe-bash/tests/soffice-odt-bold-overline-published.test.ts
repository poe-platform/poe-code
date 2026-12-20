import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice preserves bold ODT overline width and automatic resets", async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="Heavy" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="bold"/></style:style><style:style style:name="Thin" style:family="text"><style:text-properties style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="auto"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Heavy">A<text:span text:style-name="Thin">B</text:span>C</text:p></office:text></office:body></office:document-content>')
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, signal: new AbortController().signal,
      command: "soffice", ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "ABC");
    for (const glyph of page.glyphs) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = page.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && Math.abs(start.y - glyph.baselineY - (glyph.unicode === "B" ? 15.2 : 15.3)) < 0.01;
      });
      assert.equal(strokes.length, 1, glyph.unicode);
      assert.equal(strokes[0]!.strokeWidth, glyph.unicode === "B" ? 1 : 1.9);
      assert.ok(!glyph.fontName.includes("Bold"));
    }
  } finally {await fs.destroy();}
});
