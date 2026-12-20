import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "../src/commands/soffice/index.js";

for (const pattern of ["dotted", "dash", "long-dash"] as const)
test(`bundled soffice retains ${pattern} overlines and restores them after a solid reset`, async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
    `<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" style:text-overline-style="${pattern}" style:text-overline-type="single" style:text-overline-width="auto"/></style:style><style:style style:name="Reset" style:family="text"><style:text-properties style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="auto"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">A<text:span text:style-name="Reset">B</text:span>C</text:p></office:text></office:body></office:document-content>`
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
    assert.equal(page.paths.length, 3);
    for (const [index, path] of page.paths.entries()) {
      assert.equal(path.strokeWidth, 1);
      assert.deepEqual(path.dashArray ?? [], index === 1 ? [] : pattern === "dotted" ? [1] : [pattern === "long-dash" ? 8 : 4, 2]);
    }
  } finally {await fs.destroy();}
});
