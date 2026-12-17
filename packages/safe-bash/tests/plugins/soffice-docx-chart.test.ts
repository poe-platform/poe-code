import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStoredZipArchive, sofficeCommands } from "../../src/commands/soffice/index.js";

test("bundled soffice renders inline Word charts with searchable labels", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:drawing><wp:inline><wp:extent cx="5486400" cy="2743200"/><c:chart r:id="chart"/></wp:inline></w:drawing></w:r></w:p></w:body></w:document>'),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="chart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/></Relationships>'),
    "word/charts/chart1.xml": encode('<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:tx><c:v>Revenue</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>First</c:v></c:pt><c:pt idx="1"><c:v>Second</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>')
  });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await shell.exec("soffice --headless --convert-to pdf /input.docx");
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    for (const label of ["First", "Second", "Revenue"]) assert.ok(pdf.extractText().includes(label));
    assert.ok(pdf.getPage(0).evaluateDisplayList().paths.some(path => path.fillColor && path.segments.some(segment => segment.kind === "rect")));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
