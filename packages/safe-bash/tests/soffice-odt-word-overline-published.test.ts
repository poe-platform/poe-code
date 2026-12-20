import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice skips whitespace in word overlines and honors continuous resets", async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="Words" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="auto" style:text-overline-mode="skip-white-space"/></style:style><style:style style:name="Reset" style:family="text"><style:text-properties style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="auto" style:text-overline-mode="continuous"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Words">Abc Def<text:span text:style-name="Reset">Ghi Jkl</text:span>Mno Pqr</text:p></office:text></office:body></office:document-content>')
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
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "Abc DefGhi JklMno Pqr");
    let spaces = 0;
    for (const glyph of page.glyphs) {
      if (glyph.unicode === " ") spaces++;
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const covered = page.paths.some(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && Math.abs(start.y - glyph.baselineY - 15.2) < 0.01;
      });
      assert.equal(covered, glyph.unicode !== " " || spaces === 2, `space ${spaces}: ${glyph.unicode}`);
    }
    assert.equal(spaces, 3);
  } finally {await fs.destroy();}
});
