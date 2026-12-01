import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// chart2/qa/extras/data/xlsx/tdf119138-missing-autotitledeleted.xlsx
const original = readFileSync(new URL("./fixtures/bar-orientations.xlsx", import.meta.url));
const encode = (value: string) => new TextEncoder().encode(value);
for (const position of ["r", "t", "l", "b", "tr"]) it(`places XLSX legends at ${position} through both APIs`, async t => {
  const entries = readZipArchiveEntries(original);
  const drawing = new TextDecoder().decode(entries.get("xl/drawings/drawing1.xml")!);
  const anchor = drawing.split("<oneCellAnchor>")[1]!.split("</oneCellAnchor>")[0]!;
  entries.set("xl/drawings/drawing1.xml", encode(drawing.slice(0, drawing.indexOf("<oneCellAnchor>"))
    + '<oneCellAnchor><from><col>0</col><colOff>0</colOff><row>9</row><rowOff>0</rowOff></from>'
    + anchor.slice(anchor.indexOf("</from>") + 7) + '</oneCellAnchor></wsDr>'));
  entries.set("xl/charts/chart1.xml", encode(new TextDecoder().decode(entries.get("xl/charts/chart1.xml")!)
    .replace('<legendPos val="r"', `<legendPos val="${position}"`)));
  const prototype = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const rectangles = t.mock.method(prototype, "drawRect"), texts = t.mock.method(prototype, "drawText");
  let reference: Uint8Array | undefined;
  for (const route of ["cli", "command"]) {
    rectangles.mock.resetCalls(); texts.mock.resetCalls();
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const files = new Map([["/chart.xlsx", input]]), fs = new MemoryFileSystem();
    await fs.writeFile("/chart.xlsx", input);
    const args = ["--headless", "--convert-to", "pdf", "/chart.xlsx"];
    let stderr = "";
    const result = route === "cli" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "cli" ? files.get("/chart.pdf")! : await fs.readFile("/chart.pdf");
    const pdf = PdfDocument.load(output);
    assert.ok(pdf.pageCount > 0);
    if (reference) assert.deepEqual(output, reference);
    reference = output;

    const bars = rectangles.mock.calls.map(call => call.arguments[0]).filter(rect => rect.fill && rect.width !== 6 && (rect.fill.r === 68 / 255 || rect.fill.r === 237 / 255));
    assert.equal(bars.length, 12);
    const swatches = rectangles.mock.calls.map(call => call.arguments[0]).filter(rect => rect.fill && rect.width === 6);
    assert.equal(swatches.length, 2);
    for (let index = 0; index < 2; index++) {
      assert.deepEqual(swatches[index]!.fill, bars[index * 6]!.fill);
      assert.ok(swatches[index]!.x >= 0 && swatches[index]!.x + 6 < 5400000 / 12700);
      assert.ok(swatches[index]!.y >= 0 && swatches[index]!.y + 6 < 2700000 / 12700);
    }
    const labels = texts.mock.calls.filter(call => ["Batch 1", "Batch 2"].includes(call.arguments[0]));
    assert.deepEqual(labels.map(call => call.arguments[0]), ["Batch 1", "Batch 2"]);
    for (const category of ["2", "3", "4", "5", "6", "7"])
      assert.ok(texts.mock.calls.some(call => call.arguments[0] === category));
    const first = labels[0]!.arguments[1]!, second = labels[1]!.arguments[1]!;
    const left = Math.min(...bars.map(bar => bar.x)), right = Math.max(...bars.map(bar => bar.x + bar.width));
    const top = Math.max(...bars.map(bar => bar.y + bar.height)), bottom = Math.min(...bars.map(bar => bar.y));
    if (position === "t" || position === "b") {
      assert.equal(first.y, second.y);
      assert.ok(second.x! > first.x! + 30);
      assert.ok(position === "t" ? first.y! > top : first.y! < bottom - 14);
    } else {
      assert.equal(first.x, second.x);
      assert.ok(first.y! > second.y!);
      assert.ok(position === "tr" ? first.y! > top : first.y! < top && second.y! > bottom);
      assert.ok(position === "l" ? first.x! + 30 < left : first.x! > right);
    }
  }
});
