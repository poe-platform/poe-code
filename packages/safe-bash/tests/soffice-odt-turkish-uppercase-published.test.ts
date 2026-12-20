import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {Shell} from "../src/shell/index.js";
import {createStoredZipArchive, runSofficeCliSync, sofficeCommands} from "../src/commands/soffice/index.js";

for (const route of ["shell", "sync"] as const)
test(`bundled soffice honors Turkish uppercase and English span overrides (${route})`, async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Turkish" style:family="paragraph"><style:text-properties fo:language="tr" fo:country="TR" fo:text-transform="uppercase"/></style:style><style:style style:name="English" style:family="text"><style:text-properties fo:language="en" fo:country="US"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Turkish">izmir <text:span text:style-name="English">izmir</text:span> izmir</text:p></office:text></office:body></office:document-content>')
  });
  const original = input.slice(), fs = createMemoryFuseFileSystem(), shell = new Shell({fs, cwd: "/"}).use(sofficeCommands());
  try {
    let output: Uint8Array;
    if (route === "shell") {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await shell.exec("soffice --headless --convert-to pdf /input.odt");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      output = await readFuseFile(fs, "/input.pdf");
    } else {
      const files = new Map([["/input.odt", input]]);
      const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.odt"), original);
      output = files.get("/input.pdf")!;
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "İZMİR IZMIR İZMİR");
  } finally {await shell.dispose(); await fs.destroy();}
});
