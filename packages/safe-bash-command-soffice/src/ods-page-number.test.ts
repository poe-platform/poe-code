import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const route of ["bytes", "file"]) it(`preserves ODS page starts, continuation and physical counts via ${route}`, async () => {
  const starts = ["10", "continue", "3", undefined, "1"];
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    mimetype: "application/vnd.oasis.opendocument.spreadsheet",
    "styles.xml": `<office:document-styles ${ns}><office:automatic-styles>${starts.map((start, i) => `<style:page-layout style:name="layout${i}"><style:page-layout-properties ${start ? `style:first-page-number="${start}"` : ""}/></style:page-layout>`).join("")}</office:automatic-styles><office:master-styles>${starts.map((_, i) => `<style:master-page style:name="master${i}" style:page-layout-name="layout${i}"><style:footer><text:p>Page <text:page-number/> of <text:page-count/></text:p></style:footer></style:master-page>`).join("")}</office:master-styles></office:document-styles>`,
    "content.xml": `<office:document-content ${ns}><office:automatic-styles>${starts.map((_, i) => `<style:style style:name="sheet${i}" style:family="table" style:master-page-name="master${i}"/>`).join("")}</office:automatic-styles><office:body><office:spreadsheet>${starts.map((_, i) => `<table:table table:name="Sheet${i}" table:style-name="sheet${i}"><table:table-row><table:table-cell office:value-type="string"><text:p>Content${i}</text:p></table:table-cell></table:table-row></table:table>`).join("")}</office:spreadsheet></office:body></office:document-content>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const files = new Map([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.ods", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.ods"];
  let stderr = "";
  const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
    filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const pdf = PdfDocument.load(route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(filesystem, "/input.pdf"));
  assert.equal(pdf.pageCount, starts.length);
  for (const [i, page] of pdf.extractPages().entries()) {
    const lines = page.blocks.flatMap(block => block.lines.map(line => line.text));
    assert.ok(lines.includes(`Content${i}`), lines.join("\n"));
    assert.ok(lines.includes(`Page ${[10, 11, 3, 4, 1][i]} of 5`), lines.join("\n"));
  }
});
