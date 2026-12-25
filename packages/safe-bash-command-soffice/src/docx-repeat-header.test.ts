import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, mkdirFusePath } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

const row = (cells: string[], flag?: string) => `<w:tr><w:trPr><w:trHeight w:val="440" w:hRule="exact"/>${flag === undefined ? "" : `<w:tblHeader${flag ? ` w:val="${flag}"` : ""}/>`}</w:trPr>${cells.map(text => `<w:tc><w:tcPr><w:tcMar><w:top w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar></w:tcPr><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`;
const headers = [["Item", "Value"], ["Label", "Number"]];
const data = Array.from({length: 12}, (_, index) => [`Item ${String(index + 1).padStart(3, "0")}`, `Value ${index + 1}`]);
const scenarios = [
  {name: "repeat", flags: [""], count: 12, repeats: 1},
  {name: "short", flags: ["true"], count: 2, repeats: 1},
  {name: "two contiguous headers", flags: ["1", "on"], count: 12, repeats: 2},
  {name: "absent", flags: [undefined], count: 12, repeats: 0},
  ...["false", "0", "off"].map(flag => ({name: `disabled ${flag}`, flags: [flag], count: 12, repeats: 0})),
  {name: "noncontiguous flag", flags: [undefined, "true"], count: 12, repeats: 0},
  {name: "stopped header prefix", flags: ["true", "false"], count: 12, repeats: 1}
];

for (const route of ["sync", "bytes", "file", "soffice", "libreoffice"] as const)
for (const scenario of route === "sync" || route === "file" ? scenarios : scenarios.slice(0, 1)) it(`paginates DOCX table headers (${scenario.name}, ${route})`, async () => {
  const firstRows = [...headers.slice(0, scenario.flags.length), ...data.slice(0, scenario.count)];
  const secondRows = [["Other", "Column"], ...data.slice(0, 6).map((_, i) => [`Next ${i + 1}`, `Amount ${i + 1}`])];
  const table = `<w:tbl>${firstRows.map((cells, i) => row(cells, scenario.flags[i])).join("")}</w:tbl>`;
  const following = scenario.count > 2 ? `<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p><w:tbl>${secondRows.map(cells => row(cells)).join("")}</w:tbl>` : "";
  const document = (invalid = false) => createStoredZipArchive({"word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'), "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${table}${following}${invalid ? '<w:sectPr><w:pgSz w:w="0"/></w:sectPr>' : ""}<w:sectPr><w:pgSz w:w="12240" w:h="5300"/><w:pgMar w:left="1080" w:right="1080" w:top="1220" w:bottom="1080"/></w:sectPr></w:body></w:document>`)});
  const source = document(), original = source.slice(), fs = createMemoryFuseFileSystem();
  const previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", source], ["/out/input.pdf", previous]]);
  await mkdirFusePath(fs, "/out"); await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/out/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  const convert = () => route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? runSofficeCli(args, files) : route === "file" ? runSofficeFileCli(args, {filesystem: fs, ...io}) :
    (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal((await convert()).exitCode, 0, stderr);
  assert.equal(stderr, "");
  const output = route === "sync" || route === "bytes" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
  const pdf = PdfDocument.load(output);
  const expectedPages: {rows: string[][]; top: number}[] = [];
  const remaining = firstRows.slice();
  // Authored body: 265 - 61 - 54 = 150pt. Six 22pt rows + 6pt clearance
  // fit after the 11pt body-baseline inset. Both painters restore that inset
  // to place the table at the top margin. Arial 10pt ascent is 9.4pt.
  // Measure from the published page edge after Writer's MM100 rounding.
  const firstBaseline = pdf.getPage(0).height - 61 - 9.4, capacity = 6;
  expectedPages.push({rows: remaining.splice(0, capacity), top: firstBaseline});
  while (remaining.length) expectedPages.push({rows: [...firstRows.slice(0, scenario.repeats), ...remaining.splice(0, capacity - scenario.repeats)], top: firstBaseline});
  // The empty page-break paragraph consumes one 11pt font line (12.65pt).
  if (following) expectedPages.push({rows: secondRows.slice(0, 5), top: firstBaseline - 12.65}, {rows: secondRows.slice(5), top: firstBaseline});
  assert.equal(pdf.pageCount, expectedPages.length);
  let headerGeometry: unknown;
  for (const [pageIndex, expected] of expectedPages.entries()) {
    const display = pdf.getPage(pageIndex).evaluateDisplayList(), glyphs = display.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.rows.flat().join(""), `page ${pageIndex + 1}: exact ordered rows`);
    let offset = 0;
    for (const [rowIndex, cells] of expected.rows.entries()) {
      const baseline = expected.top - rowIndex * 22;
      assert.ok(baseline >= 60, `page ${pageIndex + 1}: row inside bottom margin`);
      for (const [column, cell] of cells.entries()) {
        const run = glyphs.slice(offset, offset + cell.length);
        assert.equal(run.map(g => g.unicode).join(""), cell);
        // Writer paints LTR text one 720dpi device pixel after its layout origin.
        assert.equal(run[0]!.matrix[4], 60.1 + column * 252);
        assert.ok(run.every(g => Math.abs(g.baselineY - baseline) < 0.002 && g.fontSize === 10), `page ${pageIndex + 1}, row ${rowIndex}: baseline ${run[0]!.baselineY} != ${baseline}`);
        offset += cell.length;
      }
    }
    if (pageIndex === 0 || scenario.repeats && expected.rows[0] === firstRows[0]) {
      const length = firstRows.slice(0, scenario.repeats || 1).flat().join("").length;
      const geometry = glyphs.slice(0, length).map(g => [g.unicode, g.matrix[4], g.baselineY, g.fontSize, g.fontName]);
      if (headerGeometry) assert.deepEqual(geometry, headerGeometry, "repeated header keeps its font and geometry");
      headerGeometry = geometry;
    }
  }
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  const invalid = document(true); files.set("/input.docx", invalid); await writeFuseFile(fs, "/input.docx", invalid);
  assert.notEqual((await convert()).exitCode, 0);
  assert.deepEqual(route === "sync" || route === "bytes" ? files.get("/out/input.pdf") : await readFuseFile(fs, "/out/input.pdf"), output);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), invalid);
});

for (const route of ["sync", "file"] as const)
for (const kind of ["near bottom", "headers only", "oversized"] as const) it(`keeps DOCX header groups bounded and together (${kind}, ${route})`, async () => {
  const count = kind === "oversized" ? 6 : 2;
  const head = Array.from({length: count}, (_, i) => row([`Header ${i + 1}`, "Value"], "true")).join("");
  const body = kind === "headers only" ? "" : row(["Data", "One"]);
  const before = kind === "near bottom" ? '<w:p><w:r><w:t>Before</w:t></w:r></w:p>'.repeat(5) : "";
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${before}<w:tbl>${head}${body}</w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="5300"/><w:pgMar w:left="1080" w:right="1080" w:top="1220" w:bottom="1080"/></w:sectPr></w:body></w:document>`)});
  const previous = Uint8Array.of(9, 8, 7), files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
  const output = route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  assert.equal(result.exitCode, kind === "oversized" ? 1 : 0);
  if (kind === "oversized") assert.deepEqual(output, previous);
  else {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, kind === "near bottom" ? 2 : 1);
    if (kind === "near bottom") assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Before".repeat(5));
    const glyphs = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Header 1ValueHeader 2Value" + (body ? "DataOne" : ""));
    assert.ok(Math.abs(pdf.getPage(pdf.pageCount - 1).height - glyphs[0]!.baselineY - 70.4) < 0.002);
  }
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});
