import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "../src/commands/soffice/index.js";

test("bundled synchronous soffice preserves ODT character spacing and resets", () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties fo:letter-spacing="1.5pt"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties fo:letter-spacing="normal"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">aB<text:span text:style-name="Off">aB</text:span>aB</text:p></office:text></office:body></office:document-content>')
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "aBaBaB");
  const plain = glyphs[3]!.matrix[4] - glyphs[2]!.matrix[4];
  for (const at of [0, 4]) {
    const distance = glyphs[at + 1]!.matrix[4] - glyphs[at]!.matrix[4];
    assert.ok(Math.abs(distance - plain - 1.5) < 0.03, "spacing resumes after the reset");
  }
});
