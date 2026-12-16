import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStoredZipArchive, evalSyncSoffice, sofficeCommands } from "../../src/commands/soffice/index.js";

for (const transform of ["uppercase", "lowercase", "capitalize"] as const) {
const input = createStoredZipArchive({
  "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Upper" style:family="paragraph"><style:text-properties fo:text-transform="${transform}"/></style:style><style:style style:name="Reset" style:family="text"><style:text-properties fo:text-transform="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Upper">aBc <text:span text:style-name="Reset">deF</text:span> éß</text:p></office:text></office:body></office:document-content>`)
});

for (const route of ["shell", "sync"] as const) test(`bundled soffice honors ${transform} formatting and span resets (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let output: Uint8Array;
    if (route === "shell") {
      const result = await shell.exec("soffice --headless --convert-to pdf /input.odt");
      assert.equal(result.exitCode, 0, result.stderr);
      output = await readFuseFile(fs, "/input.pdf");
    } else {
      const files = new Map([["/input.odt", input]]);
      assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.odt"],
        path => files.get(path), (path, bytes) => { files.set(path, bytes); return true; }), undefined);
      output = files.get("/input.pdf")!;
      assert.deepEqual(files.get("/input.odt"), input);
    }
    assert.equal(PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), transform === "uppercase" ? "ABC deF Éẞ" : transform === "lowercase" ? "abc deF éß" : "ABc deF Éß");
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

}
