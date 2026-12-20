import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

test("bundled soffice restores accents below ODT text after a nested reset", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
    '<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties fo:font-size="18pt" style:text-emphasize="accent below"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-emphasize="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:p><text:p>D</text:p></office:text></office:body></office:document-content>'
  )});
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const {glyphs, paths} = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
    assert.equal(paths.length, 2);
    for (const [index, path] of paths.entries()) {
      assert.equal(path.segments.filter(segment => segment.kind === "close").length, 1);
      const glyph = glyphs[index * 2]!;
      const points = path.segments.flatMap(segment => "x" in segment ? [segment] : []);
      const center = (Math.min(...points.map(point => point.x)) + Math.max(...points.map(point => point.x))) / 2;
      assert.ok(center > glyph.matrix[4] && center < glyph.matrix[4] + glyph.advanceWidth);
      assert.ok(points.every(point => point.y < glyph.baselineY));
      assert.equal(path.segments.filter(segment => segment.kind === "cubic").length, 7);
      assert.equal(path.segments.filter(segment => segment.kind === "line").length, 2);
    }
  } finally {await fs.destroy();}
});
