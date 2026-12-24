import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice preserves a leading empty ODT position token", async () => {
  const fs = createMemoryFuseFileSystem(), pages: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>[] = [];
  try {
    for (const position of [" 25% 70%", "0% 25%"]) {
      const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
        `<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" style:text-position="${position}"/></style:style><style:style style:name="Normal" style:family="text"><style:text-properties style:text-position="0% 100%"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">A<text:span text:style-name="Normal">B</text:span>C</text:p></office:text></office:body></office:document-content>`
      )});
      await writeFuseFile(fs, "/input.odt", input);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      pages.push(pdf.getPage(0).evaluateDisplayList());
    }
    assert.deepEqual(pages[0]!.glyphs.map(glyph => [glyph.unicode, glyph.fontSize]), [["A", 4.5], ["B", 18], ["C", 4.5]]);
    assert.deepEqual(pages[0], pages[1]);
    assert.ok(pages[0]!.glyphs.every(glyph => glyph.baselineY === pages[0]!.glyphs[0]!.baselineY));
  } finally {await fs.destroy();}
});
