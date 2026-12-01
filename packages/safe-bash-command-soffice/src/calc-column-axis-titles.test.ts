import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/data/xlsx/tdf119138-missing-autotitledeleted.xlsx.
// Original SHA256: 5f933913bb9a6c5c9404b778dc0d8e2f78c3eeb07cfb20087b19ddd47908cca1.
// Only drawing1.xml changed: retain the first anchor and move it to A10.
const original = readFileSync(new URL("./fixtures/column-axis-titles.xlsx", import.meta.url));
for (const variant of ["original", "changed", "reference", "horizontal"]) it(`renders independent XLSX column axis titles (${variant})`, async t => {
  const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
  let chart = decode.decode(entries.get("xl/charts/chart1.xml")!);
  const category = (variant === "original" || variant === "horizontal") ? "Sample length (mm)" : variant === "changed" ? "CATEGORY QA" : "Batch 1";
  const value = (variant === "original" || variant === "horizontal") ? "Test number" : variant === "changed" ? "VALUE QA" : "Batch 2";
  if (variant === "horizontal") chart = chart.replace('<barDir val="col"/>', '<barDir val="bar"/>');
  if (variant === "changed") chart = chart.replace("Sample length (mm)", category).replace("Test number", value);
  if (variant === "reference") for (const [label, cell] of [["Sample length (mm)", "B1"], ["Test number", "C1"]]) {
    const start = chart.lastIndexOf("<tx>", chart.indexOf(label!)), end = chart.indexOf("</tx>", start) + 5;
    chart = chart.slice(0, start) + `<tx><strRef><f>Sheet!${cell}</f><strCache><pt idx="0"><v>STALE</v></pt></strCache></strRef></tx>` + chart.slice(end);
  }
  entries.set("xl/charts/chart1.xml", encode.encode(chart));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const labels: Parameters<PdfPage["drawText"]>[] = [];
  const drawText = PdfPage.prototype.drawText;
  t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
    if (this.width < 500) labels.push(args);
    return drawText.apply(this, args);
  });
  let reference: Uint8Array | undefined;
  for (const route of ["sdk", "command"]) {
    labels.length = 0;
    const files = new Map([["/input.xlsx", input]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.xlsx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
    let stderr = "";
    const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "sdk" ? files.get("/input.pdf")! : await fs.readFile("/input.pdf");
    if (reference) assert.deepEqual(output, reference);
    reference = output;
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 1);
    const horizontal = labels.find(([label, options]) => label === (variant === "horizontal" ? value : category) && options.size === 9)?.[1];
    const vertical = labels.find(([label, options]) => label === (variant === "horizontal" ? category : value) && options.size === 9)?.[1];
    assert.ok(horizontal, "category title is rendered");
    assert.ok(vertical, "value title is rendered independently");
    assert.equal(horizontal.rotateRadians ?? 0, 0);
    assert.equal(vertical.rotateRadians, Math.PI / 2);
    assert.ok(horizontal.y < labels.find(([label]) => label === "2")![1].y, "category title is below the ticks");
    assert.ok(vertical.x < labels.find(([label]) => label === "0")![1].x, "value title is left of the ticks");
    assert.deepEqual(labels.filter(([, options]) => options.size === 14).map(([label]) => label), ["Bar Chart"]);
    for (const label of ["Batch 1", "Batch 2", "2", "7"]) assert.ok(labels.some(([text]) => text === label), label);
    assert.ok(!labels.some(([label]) => label.includes("STALE") || label.includes("Sheet!")));
  }
});
