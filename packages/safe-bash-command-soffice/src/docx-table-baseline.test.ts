import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

async function convert(input: Uint8Array, route: "command" | "sync") {
  if (route === "sync") {
    const original = input.slice(), files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync"] as const)
it(`preserves zero-margin cell geometry when paragraph baselines follow font ascent (${route})`, async () => {
  const pages = [];
  for (const name of ["paragraph-baseline-control", "table-first-baseline", "table-after-baseline"]) {
    const result = await convert(new Uint8Array(await readFile(new URL(`./fixtures/${name}.docx`, import.meta.url))), route);
    assert.equal(result.length, 1);
    pages.push(result[0]!);
  }
  const control = pages[0]!, first = pages[1]!, after = pages[2]!;
  assert.equal(first.glyphs.map(g => g.unicode).join(""), "Cell marker");
  assert.equal(after.glyphs.map(g => g.unicode).join(""), "Body markerCell marker");
  // Body and cell text use Arial's 10.3pt ascent.
  assert.equal(control.glyphs[0]!.baselineY, 709.7);
  assert.ok(Math.abs(control.glyphs[11]!.baselineY - 697.05) < 0.001);
  assert.equal(after.glyphs[0]!.baselineY, control.glyphs[0]!.baselineY);
  assert.equal(first.glyphs[0]!.baselineY, 709.7);
  assert.ok(Math.abs(after.glyphs[11]!.baselineY - 697.05) < 0.002);
  // The WASM oracle advances both ordinary paragraphs and the following table by 12.65pt.
  assert.ok(Math.abs(first.glyphs[0]!.baselineY - after.glyphs[11]!.baselineY - 12.65) < 0.001);
});

for (const route of ["command", "sync"] as const)
for (const rule of ["exact", "atLeast"]) it(`preserves cell padding, alignment and multiline layout with ${rule} row height (${route})`, async () => {
  const row = `<w:tr><w:trPr><w:trHeight w:val="${rule === "exact" ? 1200 : 200}" w:hRule="${rule}"/></w:trPr>${["top", "center", "bottom"].map(alignment => `<w:tc><w:tcPr><w:shd w:fill="FFFFFF"/><w:tcMar><w:top w:w="80"/><w:bottom w:w="120"/></w:tcMar><w:vAlign w:val="${alignment}"/></w:tcPr><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr><w:t>A</w:t><w:br/><w:t>B</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${row.repeat(12)}</w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)});
  const pages = await convert(input, route);
  assert.equal(pages.length, rule === "exact" ? 2 : 1);
  assert.equal(pages.flatMap(page => page.glyphs).map(g => g.unicode).join(""), "ABABAB".repeat(12));
  for (const page of pages) {
    const glyphs = page.glyphs;
    assert.equal(glyphs[0]!.baselineY, 720 - 4 - 10.3, "padding starts at the content top on every page");
    for (let offset = 0; offset < glyphs.length; offset += 6) {
      const frame = page.paths.filter(path => path.segments[0]?.kind === "rect")[offset / 2]!.segments[0]!;
      assert.equal(frame.kind, "rect");
      if (frame.kind !== "rect") throw new Error("Missing row frame");
      assert.ok(Math.abs(frame.height - (rule === "exact" ? 60 : 35.3)) < 0.002);
      const top = glyphs[offset]!.baselineY, center = glyphs[offset + 2]!.baselineY, bottom = glyphs[offset + 4]!.baselineY;
      assert.ok(Math.abs((top - center) - (center - bottom)) < 0.002);
      assert.ok(Math.abs(top - bottom - (rule === "exact" ? 24.7 : 0)) < 0.002);
      for (let cell = 0; cell < 3; cell++) {
        assert.ok(Math.abs(glyphs[offset + cell * 2]!.baselineY - glyphs[offset + cell * 2 + 1]!.baselineY - 12.65) < 0.002);
        assert.ok(glyphs[offset + cell * 2 + 1]!.bbox[1] >= frame.y);
      }
    }
  }
});
