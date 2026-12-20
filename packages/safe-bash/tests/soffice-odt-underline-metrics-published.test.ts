import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice uses the selected font for ODT single underline geometry", async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties fo:font-family="Courier New" fo:font-size="18pt" style:text-underline-style="solid" style:text-underline-type="single"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-underline-type="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:p></office:text></office:body></office:document-content>')
  });
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.equal(page.glyphs.map(g => g.unicode).join(""), "ABC");
    assert.equal(page.paths.length, 2);
    for (const glyph of page.glyphs) {
      assert.equal(glyph.fontName, "LiberationMono");
      assert.equal(glyph.fontSize, 18);
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const paths = page.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle;
      });
      assert.equal(paths.length, glyph.unicode === "B" ? 0 : 1);
      for (const path of paths) {
        const start = path.segments[0]!;
        assert.ok(start.kind === "move");
        assert.ok(Math.abs(path.strokeWidth - 1.3) < 0.001);
        assert.ok(Math.abs(glyph.baselineY - start.y - 2.8) < 0.001);
      }
    }
  } finally {await fs.destroy();}
});
