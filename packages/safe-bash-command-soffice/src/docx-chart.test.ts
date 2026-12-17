import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

const bar = new Uint8Array(readFileSync(new URL("./fixtures/inline-bar-chart.docx", import.meta.url)));
const alternative = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body><mc:AlternateContent><mc:Choice Requires="cx"><w:p><w:r><w:drawing><cx:chart/></w:drawing></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>Fallback marker</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent></w:body></w:document>')});

for (const [name, input] of [["bar", bar], ["fallback", alternative]] as const)
  for (const exists of [false, true]) it(`renders DOCX ${name} to PDF (existing: ${exists})`, async () => {
    const original = input.slice(), files = new Map([["/input.docx", input]]);
    if (exists) files.set("/input.pdf", Uint8Array.of(1, 2, 3));
    const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const text = pdf.extractText();
    if (name === "bar") {
      for (const label of ["Category 1", "Category 4", "Series 1", "Series 3"]) assert.ok(text.includes(label), text);
      const bars = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "rect" && segment.height > 2 * segment.width));
      assert.equal(bars.length, 12, "paint all twelve colored bars");
      const rectangles = bars.map(path => path.segments.find(segment => segment.kind === "rect")!);
      assert.ok(Math.abs(rectangles[0]!.height / rectangles[1]!.height - 4.3 / 2.5) < 0.001, "bar heights follow cached values");
      assert.ok(Math.abs(bars[0]!.fillColor!.b - 213 / 255) < 0.00001, "use the document theme accent");
    } else assert.ok(text.includes("Fallback marker"), text);
    assert.deepEqual(files.get("/input.docx"), original);
  });

for (const problem of ["missing part", "missing relationship", "external relationship", "unsupported chart"] as const)
  for (const exists of [false, true]) it(`preserves output for ${problem} (existing: ${exists})`, async () => {
    const entries = readZipArchiveEntries(bar);
    if (problem === "missing part") entries.delete("word/charts/chart1.xml");
    if (problem === "missing relationship") {
      const path = "word/_rels/document.xml.rels";
      entries.set(path, new TextEncoder().encode(new TextDecoder().decode(entries.get(path)).replace('Id="rId5"', 'Id="missing"')));
    }
    if (problem === "external relationship") {
      const path = "word/_rels/document.xml.rels";
      entries.set(path, new TextEncoder().encode(new TextDecoder().decode(entries.get(path)).replace('Target="charts/chart1.xml"', 'Target="charts/chart1.xml" TargetMode="External"')));
    }
    if (problem === "unsupported chart") {
      const path = "word/charts/chart1.xml";
      entries.set(path, new TextEncoder().encode(new TextDecoder().decode(entries.get(path)).replaceAll("c:barChart", "c:radarChart")));
    }
    const input = createStoredZipArchive(Object.fromEntries(entries)), previous = Uint8Array.of(1, 2, 3);
    const files = new Map([["/input.docx", input]]);
    if (exists) files.set("/input.pdf", previous);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes(problem === "unsupported chart" ? "chart type" : "referenced DOCX chart"), result.stderr);
    assert.deepEqual(files.get("/input.pdf"), exists ? previous : undefined);
    assert.deepEqual(files.get("/input.docx"), input);
  });

for (const convert of [runSofficeCliSync, runSofficeCli]) it(`${convert.name} permits inert chart parts`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>No chart occurrence</w:t></w:r></w:p></w:body></w:document>'),
    "word/charts/chart1.xml": new TextEncoder().encode('<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>')
  });
  const files = new Map([["/input.docx", input]]);
  const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(PdfDocument.load(files.get("/input.pdf")!).extractText().includes("No chart occurrence"));
});

it("sync chart conversion directs callers to the asynchronous API without replacing output", () => {
  const previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", bar], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous runSofficeCli"), result.stderr);
  assert.deepEqual(files.get("/input.pdf"), previous);
});

for (const cancelled of [false, true]) it(`streaming DOCX chart conversion (cancelled: ${cancelled})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", bar);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (cancelled) controller.abort(new Error("cancel chart export"));
    const command = createSofficeCommand();
    let diagnostic = "";
    const execute = async () => command.execute({command: command.name, cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    if (cancelled) {
      await assert.rejects(execute);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } else {
      assert.equal((await execute()).exitCode, 0, diagnostic);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.ok(pdf.extractText().includes("Category 4"));
      assert.ok(pdf.getPage(0).evaluateDisplayList().paths.length >= 12);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), bar);
  } finally { await fs.destroy(); }
});
