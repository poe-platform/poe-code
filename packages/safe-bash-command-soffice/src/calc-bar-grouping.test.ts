import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// chart2/qa/extras/data/xlsx/tdf119138-missing-autotitledeleted.xlsx
const original = readFileSync(new URL("./fixtures/bar-orientations.xlsx", import.meta.url));
const encode = (value: string) => new TextEncoder().encode(value);
for (const chart of [0, 1, 2, 3, 4]) it(`renders live bar chart ${chart || "original collection"} through both APIs`, async t => {
  const entries = readZipArchiveEntries(original);
  if (chart) {
    const drawing = new TextDecoder().decode(entries.get("xl/drawings/drawing1.xml")!);
    const anchor = drawing.split("<oneCellAnchor>")[chart]!.split("</oneCellAnchor>")[0]!;
    const rest = anchor.slice(anchor.indexOf("</from>") + 7);
    entries.set("xl/drawings/drawing1.xml", encode(drawing.slice(0, drawing.indexOf("<oneCellAnchor>"))
      + '<oneCellAnchor><from><col>0</col><colOff>0</colOff><row>9</row><rowOff>0</rowOff></from>' + rest + '</oneCellAnchor></wsDr>'));
  }
  const prototype = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const rectangles = t.mock.method(prototype, "drawRect"), texts = t.mock.method(prototype, "drawText");
  for (const changed of [false, true]) {
    if (changed) entries.set("xl/worksheets/sheet1.xml", encode(new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")!)
      .replace('<c r="B2" t="n"><v>10</v>', '<c r="B2" t="n"><v>80</v>')));
    let reference: Uint8Array | undefined;
    for (const route of ["cli", "command"]) {
      rectangles.mock.resetCalls(); texts.mock.resetCalls();
      const input = createStoredZipArchive(Object.fromEntries(entries));
      const files = new Map([["/chart.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/chart.xlsx", input);
      const args = ["--headless", "--convert-to", "pdf", "/chart.xlsx"];
      let stderr = "";
      const result = route === "cli" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "cli" ? files.get("/chart.pdf")! : await readFuseFile(fs, "/chart.pdf");
      const pdf = PdfDocument.load(output);
      assert.ok(pdf.pageCount > 0);
      if (reference) assert.deepEqual(output, reference);
      reference = output;
      if (!chart) continue;
      const fills = rectangles.mock.calls.map(call => call.arguments[0]);
      const swatches = fills.filter(rect => rect.width === 6 && rect.height === 6);
      const bars = fills.filter(rect => rect.fill && rect.width !== 6 && swatches.some(({ fill }) =>
        fill && rect.fill!.r === fill.r && rect.fill!.g === fill.g && rect.fill!.b === fill.b));
      assert.equal(bars.length, 12);
      const horizontal = chart === 2 || chart === 4;
      const sizes = bars.map(rect => horizontal ? rect.width : rect.height);
      const first = changed ? 80 : 10;
      const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.001, `${actual} != ${expected}`);
      close(sizes[0]! / sizes[6]!, first / 30);
      if (chart >= 3) {
        for (let i = 0; i < 6; i++) {
          const a = bars[i]!, b = bars[i + 6]!;
          close(horizontal ? a.y : a.x, horizontal ? b.y : b.x);
          close(horizontal ? a.x + a.width : a.y + a.height, horizontal ? b.x : b.y);
        }
      }
      if (chart === 4) {
        close(sizes[0]! / (sizes[0]! + sizes[6]!), first / (first + 30));
        for (let i = 1; i < 6; i++) close(sizes[i]! + sizes[i + 6]!, sizes[0]! + sizes[6]!);
        assert.ok(texts.mock.calls.some(call => call.arguments[0] === "100%"));
      } else close(sizes[0]! / sizes[1]!, first / 40);
    }
  }
});

it("renders all-zero stacked series without an invalid scale", async t => {
  const prototype = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const texts = t.mock.method(prototype, "drawText");
  const entries = readZipArchiveEntries(original);
  let sheet = new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")!);
  for (const column of ["B", "C"]) for (let row = 2; row <= 7; row++) {
    const start = sheet.indexOf(`<c r="${column}${row}"`), value = sheet.indexOf("<v>", start), end = sheet.indexOf("</v>", value);
    sheet = sheet.slice(0, value + 3) + "0" + sheet.slice(end);
  }
  entries.set("xl/worksheets/sheet1.xml", encode(sheet));
  const files = new Map([["/chart.xlsx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/chart.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(PdfDocument.load(files.get("/chart.pdf")!).pageCount > 0);
  assert.ok(texts.mock.calls.some(call => call.arguments[0] === "100%"), "empty percent chart retains its value axis");
});
