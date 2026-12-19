import assert from "node:assert/strict";
import {test} from "node:test";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "../../src/commands/soffice/index.js";

test("bundled soffice preserves authored DOCX picture names in editable ODT", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const image = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
  const input = createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><wp:docPr id="1" name="Příloha Ⅲ &amp; Team Logo"/><a:blip r:embed="picture"/></wp:inline></w:drawing></w:r></w:p></w:body></w:document>'),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="picture" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/picture.png"/></Relationships>'),
    "word/media/picture.png": image
  });
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const entries = readZipArchiveEntries(files.get("/input.odt")!);
  const content = new TextDecoder().decode(entries.get("content.xml"));
  assert.ok(content.includes('draw:name="Příloha Ⅲ &amp; Team Logo"'));
  assert.ok(content.includes('svg:width="72pt" svg:height="36pt"'));
  assert.deepEqual([...entries].find(([name]) => name.startsWith("Pictures/"))?.[1], image);
  assert.deepEqual(files.get("/input.docx"), input);
});
