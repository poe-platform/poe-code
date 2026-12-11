import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { IntegerTable } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";

it("keeps inherited formatting and source bytes with unused styles without scalar token traversal", async context => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const images: Uint8Array[] = [];
  for (const unused of [0, 40]) {
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document ${namespace}><w:body><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr><w:r><w:t>Inherited</w:t></w:r></w:p></w:body></w:document>`),
      "word/styles.xml": encode(`<w:styles ${namespace}><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>` +
        Array.from({length: unused}, (_, index) => `<w:style w:type="paragraph" w:styleId="Unused${index}"><w:name w:val="Unused"/><w:rPr><w:i/><w:sz w:val="22"/></w:rPr></w:style>`).join("") + '</w:styles>')
    });
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const gets = context.mock.method(IntegerTable.prototype, "get"), tokens = context.mock.method(OfficeXml.prototype, "token");
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
      });
      const reads = gets.mock.callCount(), visits = tokens.mock.callCount();
      context.mock.restoreAll();
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      assert.equal(pdf.extractText(), "Inherited");
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.ok(glyphs.every(glyph => glyph.fontSize === 15 && glyph.fontName === "Helvetica-Bold"));
      images.push(pdf.getPage(0).renderToPng());
      assert.ok(visits > 0 && reads < visits * 2, "style passes must not traverse four scalar fields per token");
    } finally {
      context.mock.restoreAll();
      await fs.destroy();
    }
  }
  assert.deepEqual(images[1], images[0]);
});
