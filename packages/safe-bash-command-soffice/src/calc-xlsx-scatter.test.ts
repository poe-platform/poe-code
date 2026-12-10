import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Apache POI (Apache-2.0), revision 52401ba0d834014c098a60873f24022ee401df3f,
// test-data/spreadsheet/chartTitle_withTitleFormula.xlsx
// SHA256: 120375c8bfd5b5e7cbb388531a1f328adde31f628419cfdc29202981e3a7bd93.
const original = readFileSync(new URL("./fixtures/chartTitle_withTitleFormula.xlsx", import.meta.url));
for (const variant of ["original", "changed", "uncached", "stale", "smooth", "mixed", "missing-reference"]) it(`exports numeric XLSX scatter charts atomically (${variant})`, async t => {
  const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
  let chart = decode.decode(entries.get("xl/charts/chart1.xml")!);
  const changed = variant === "changed" || variant === "uncached" || variant === "stale";
  const title = changed ? "Changed workbook title" : "Formula Title from Excel 2016";
  if (changed) {
    entries.set("xl/worksheets/sheet1.xml", encode.encode(decode.decode(entries.get("xl/worksheets/sheet1.xml")!).replace('<c r="A4"><v>5</v>', '<c r="A4"><v>9</v>')));
    entries.set("xl/sharedStrings.xml", encode.encode(decode.decode(entries.get("xl/sharedStrings.xml")!).replace("Formula Title from Excel 2016", title)));
    if (variant !== "stale") chart = chart.replace("Formula Title from Excel 2016", title).replace('<c:v>5</c:v>', '<c:v>9</c:v>');
  }
  if (variant === "uncached") for (const tag of ["numCache", "strCache"]) while (chart.includes(`<c:${tag}>`)) {
    const start = chart.indexOf(`<c:${tag}>`), end = chart.indexOf(`</c:${tag}>`, start) + tag.length + 5;
    chart = chart.slice(0, start) + chart.slice(end);
  }
  if (variant === "missing-reference") chart = chart.replace("<c:f>Sheet1!$A$1:$A$4</c:f>", "");
  if (variant === "smooth") chart = chart.replace('<c:smooth val="0"/>', '<c:smooth val="1"/>');
  if (variant === "mixed") chart = chart.replace('</c:scatterChart>', '</c:scatterChart><c:lineChart/>');
  entries.set("xl/charts/chart1.xml", encode.encode(chart));
  const source = variant === "original" ? original : createStoredZipArchive(Object.fromEntries(entries));
  const paths: Parameters<PdfPage["drawPath"]>[] = [], labels: string[] = [];
  const drawPath = PdfPage.prototype.drawPath, drawText = PdfPage.prototype.drawText;
  t.mock.method(PdfPage.prototype, "drawPath", function (this: PdfPage, ...args: Parameters<typeof drawPath>) { paths.push(args); return drawPath.apply(this, args); });
  t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) { labels.push(args[0]); return drawText.apply(this, args); });
  let reference: Uint8Array | undefined;
  for (const route of ["async", "command"]) {
    paths.length = 0; labels.length = 0;
    const previous = encode.encode("UNCHANGED"), files = new Map([["/input.xlsx", source], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", source); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
    });
    const output = route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (variant === "smooth" || variant === "mixed" || variant === "missing-reference") {
      assert.equal(result.exitCode, 1); assert.deepEqual(output, previous); continue;
    }
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal(PdfDocument.load(output).pageCount, 1);
    if (reference) assert.deepEqual(output, reference); reference = output;
    assert.ok(labels.includes(title));
    assert.ok(!labels.some(label => label.includes("Sheet1!")));
    const connection = paths.find(([segments, options]) => segments.length === 4 && options?.stroke?.b === 213 / 255)!;
    assert.ok(connection, "theme accent1 (#5B9BD5) connected four-point series");
    const points = connection[0].map(point => {
      assert.ok(point.kind === "move" || point.kind === "line");
      return point;
    });
    assert.ok(Math.abs((points[1]!.x - points[0]!.x) / (points[3]!.x - points[0]!.x) - 1 / (changed ? 8 : 4)) < 1e-10);
    assert.ok(Math.abs((points[2]!.y - points[1]!.y) / (points[0]!.y - points[1]!.y) - 1.5 / 5.3) < 1e-10);
    assert.equal(paths.filter(([, options]) => options?.fill?.b === 213 / 255).length, 4, "four circle markers");
  }
});
