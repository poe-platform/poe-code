import assert from "node:assert/strict";
import {test} from "node:test";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

test("bundled soffice preserves synchronous run shading inside table text", () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:r><w:rPr><w:shd w:val="clear" w:fill="FFFF00"/><w:b/></w:rPr><w:t>Target</w:t></w:r><w:r><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')
  });
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "html", "/input.docx"], path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual([...files.keys()], ["/input.docx", "/input.html"]);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes('<td>Before <span style="background-color:#FFFF00"><b>Target</b></span> After</td>'));
});
