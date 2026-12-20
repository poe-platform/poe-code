import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice normalizes ODT sizes while keeping glyph paint separate from layout", async () => {
  const fs = createMemoryFuseFileSystem(), pages = [];
  try {
    for (const size of [8.24, 8.25, 8.26, 8.3]) {
      const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
        `<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-size="${size}pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">Abc Def MW</text:p></office:text></office:body></office:document-content>`
      )});
      const original = input.slice();
      await writeFuseFile(fs, "/input.odt", input);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.extractText().trim(), "Abc Def MW");
      pages.push(pdf.getPage(0).evaluateDisplayList());
    }
    assert.deepEqual(pages[0], pages[1]);
    assert.deepEqual(pages[2], pages[1]);
    assert.ok(pages.every(page => page.glyphs.every(glyph => glyph.fontSize === 8.3)));
    assert.ok(pages[1]!.glyphs.at(-1)!.matrix[4] < pages[3]!.glyphs.at(-1)!.matrix[4],
      "fractional layout stays narrower than authored 8.3pt despite the same paint size");
  } finally {await fs.destroy();}
});
