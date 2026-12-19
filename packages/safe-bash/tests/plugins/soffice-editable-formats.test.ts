import assert from "node:assert/strict";
import { test } from "node:test";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "../../src/commands/soffice/index.js";

test("bundled soffice exports an editable spreadsheet and encoded text", async () => {
  const csv = new TextEncoder().encode("item,qty\nwidget,3\n"), files = new Map([["/book.csv", csv]]);
  const converted = await runSofficeCli(["--convert-to", "fods:OpenDocument Spreadsheet Flat XML", "/book.csv"], files);
  assert.equal(converted.exitCode, 0, converted.stderr);
  const flat = new TextDecoder().decode(files.get("/book.fods")!);
  assert.ok(flat.includes("office:document"));
  assert.ok(flat.includes('office:value="3"'));
  const text = await runSofficeCli(["--convert-to", "txt:Text (encoded):UNICODE,CRLF", "--outdir", "/export", "/book.csv"], files);
  assert.equal(text.exitCode, 0, text.stderr);
  assert.deepEqual(files.get("/export/book.txt"), new Uint8Array(Buffer.from("\uFEFFitem\tqty\r\nwidget\t3\r\n", "utf16le")));
  assert.deepEqual(files.get("/book.csv"), csv);
});

test("bundled soffice retains custom complex fonts in editable Hebrew headers and footers", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paragraph = '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="A&amp;B &quot;Complex&quot;"/></w:rPr><w:t>ABC אבג 123.</w:t></w:r></w:p>';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph}</w:ftr>`)
  });
  const original = input.slice(), files = new Map([["/source.docx", input], ["/source.odt", encode("previous ODT")]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const styles = new TextDecoder().decode(readZipArchiveEntries(files.get("/source.odt")!).get("styles.xml"));
  assert.ok(styles.includes('fo:font-family="Arial"'));
  assert.ok(styles.includes('style:font-family-complex="A&amp;B &quot;Complex&quot;"'));
  // ODT serializes spaces as text:s elements between these words.
  for (const word of ["ABC", "אבג", "123."]) assert.equal(styles.split(word).length - 1, 2);
  assert.deepEqual(files.get("/source.docx"), original);
});
