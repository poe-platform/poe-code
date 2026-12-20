import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice paints both wavy ODT overline strokes", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
    '<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" style:text-overline-style="wave" style:text-overline-type="double" style:text-overline-width="auto"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">Abc Def</text:p></office:text></office:body></office:document-content>'
  )});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "Abc Def");
    assert.equal(page.paths.length, 2);
    for (const [index, stroke] of page.paths.entries()) {
      const start = stroke.segments[0]!;
      assert.ok(start.kind === "move");
      assert.ok(Math.abs(start.y - page.glyphs[0]!.baselineY - [14.9, 14.15][index]!) < 0.001);
      assert.equal(stroke.strokeWidth, 0.05);
      assert.equal(stroke.segments.length, 28);
      assert.ok(stroke.segments.slice(1).every(segment => segment.kind === "cubic"));
      assert.deepEqual(stroke.strokeColor, page.glyphs[0]!.color);
    }
  } finally {await fs.destroy();}
});
