import assert from "node:assert/strict";
import {test} from "node:test";
import {createStoredZipArchive, runSofficeCli} from "../../src/commands/soffice/index.js";

test("bundled soffice retains editable IF fields in RTF headers and footers", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paragraph = '<w:p><w:fldSimple w:instr="IF 1 &lt; 2 &quot;Approved branch&quot; &quot;Rejected branch&quot;"><w:r><w:t>Old result</w:t></w:r></w:fldSimple></w:p>';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph}</w:ftr>`)
  });
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = new TextDecoder().decode(files.get("/input.rtf"));
  for (const kind of ["header", "footer"]) {
    const start = output.indexOf(`{\\${kind} `), end = output.indexOf("}\n", start);
    assert.ok(start > 0 && end > start, output);
    const story = output.slice(start, end);
    assert.ok(story.includes('{\\*\\fldinst IF 1 < 2 "Approved branch" "Rejected branch"}'), story);
    assert.ok(story.includes("Old result"), story);
  }
  assert.deepEqual(files.get("/input.docx"), input);
});
