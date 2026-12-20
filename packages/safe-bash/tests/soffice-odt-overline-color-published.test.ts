import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice retains explicit overline paint and font-color resets", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
    '<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:text-properties fo:color="#3466A3" style:text-overline-style="solid" style:text-overline-color="#D02030"/></style:style><style:style style:name="Reset" style:family="text"><style:text-properties style:text-overline-color="font-color"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">A<text:span text:style-name="Reset">B</text:span>C</text:p></office:text></office:body></office:document-content>'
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
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "ABC");
    assert.equal(page.paths.length, 3, "expected three overline portions");
    for (const [index, glyph] of page.glyphs.entries()) {
      const stroke = page.paths[index]!.strokeColor!, expected = index === 1 ? [52, 102, 163] : [208, 32, 48];
      [stroke.r, stroke.g, stroke.b].forEach((channel, i) => assert.ok(Math.abs(channel - expected[i]! / 255) < 0.00001, "overline color for " + glyph.unicode));
      [glyph.color!.r, glyph.color!.g, glyph.color!.b].forEach((channel, i) => assert.ok(Math.abs(channel - [52, 102, 163][i]! / 255) < 0.00001, "glyph color"));
    }
  } finally {await fs.destroy();}
});
