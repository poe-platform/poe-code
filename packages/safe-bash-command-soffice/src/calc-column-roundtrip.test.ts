import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url));
const encode = (text: string) => new TextEncoder().encode(text);
for (const anchor of ["oneCellAnchor", "twoCellAnchor"]) it(`prints exported clustered columns with ${anchor} and live values through both APIs`, async t => {
  const files = new Map([["/chart.ods", original as Uint8Array]]);
  const exported = await runSofficeCli(["--convert-to", "xlsx", "/chart.ods"], files);
  assert.equal(exported.exitCode, 0, exported.stderr);
  const entries = readZipArchiveEntries(files.get("/chart.xlsx")!);
  if (anchor === "twoCellAnchor") {
    const drawing = new TextDecoder().decode(entries.get("xl/drawings/odf1.xml")!);
    // Same start cell plus the anchor extent: offsets may extend beyond that cell.
    entries.set("xl/drawings/odf1.xml", encode(drawing.split("oneCellAnchor").join("twoCellAnchor")
      .replace('<xdr:ext cx="8027280" cy="3162240"/>', '<xdr:to><xdr:col>0</xdr:col><xdr:colOff>8086320</xdr:colOff><xdr:row>15</xdr:row><xdr:rowOff>3276720</xdr:rowOff></xdr:to>')));
  }
  const prototype = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const rectangles = t.mock.method(prototype, "drawRect"), texts = t.mock.method(prototype, "drawText"), contents = t.mock.method(prototype, "setRawContentStream");
  let originalHeight = 0;
  for (const changed of [false, true]) {
    if (changed) {
      const sheet = new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")!);
      const start = sheet.indexOf('<c r="E11"'), end = sheet.indexOf('</c>', start);
      assert.ok(start >= 0 && end > start);
      const opening = sheet.slice(start, sheet.indexOf('>', start) + 1);
      entries.set("xl/worksheets/sheet1.xml", encode(sheet.slice(0, start) + opening + '<v>2000000</v></c>' + sheet.slice(end + 4)));
    }
    let reference: Uint8Array | undefined;
    for (const route of ["async", "command"]) {
      rectangles.mock.resetCalls(); texts.mock.resetCalls(); contents.mock.resetCalls();
      const input = createStoredZipArchive(Object.fromEntries(entries));
      files.set("/chart.xlsx", input);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/chart.xlsx", input);
      const args = ["--convert-to", "pdf", "/chart.xlsx"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "async" ? files.get("/chart.pdf")! : await readFuseFile(fs, "/chart.pdf");
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 2);
      for (let page = 0; page < 2; page++) assert.equal(pdf.getPage(page).evaluateDisplayList().images.length, 1);
      const labels = texts.mock.calls.map(call => String(call.arguments[0]));
      for (const label of ["Annaul Revenue", "Inkjet", "Leser", "Multifunction", "Picture", "1. quarter", "2. quarter", "3. quarter"]) assert.ok(labels.includes(label), label);
      assert.equal(labels.filter(label => label.endsWith(". quarter")).length, 3);
      const bars = rectangles.mock.calls.map(call => call.arguments[0]).filter(rect => rect.width > 10 && rect.width < 80 && rect.height > 10);
      assert.equal(bars.length, 3, "solid series has three live categories");
      const fills = contents.mock.calls.filter(call => {
        const value = call.arguments[0];
        return typeof value !== "string" && new TextDecoder().decode(value).trimEnd().endsWith("re f Q");
      });
      assert.equal(fills.length, 12, "three bitmap series have three bars and a legend swatch each");
      if (!changed) originalHeight = bars[0]!.height;
      else assert.ok(Math.abs(bars[0]!.height / originalHeight - 2000000 / 4399120) < 0.001, "E11 changes the first bar height");
      if (reference) assert.deepEqual(output, reference);
      reference = output;
    }
  }
});

it("rejects invalid one-cell extents and unsupported bar groupings without replacing output", async () => {
  const files = new Map([["/chart.ods", original as Uint8Array]]);
  assert.equal((await runSofficeCli(["--convert-to", "xlsx", "/chart.ods"], files)).exitCode, 0);
  const exported = files.get("/chart.xlsx")!;
  for (const [path, before, after, error] of [
    ["xl/drawings/odf1.xml", 'cx="8027280"', 'cx="0"', "Invalid Calc chart dimensions"],
    ["xl/drawings/odf1.xml", 'cy="3162240"', 'cy="-1"', "Invalid Calc chart dimensions"],
    ["xl/drawings/odf1.xml", 'cx="8027280"', 'cx="Infinity"', "Invalid Calc chart dimensions"],
    ["xl/charts/odf1-1.xml", 'val="clustered"', 'val="unsupported"', "Unsupported Calc Cartesian chart type"],
    ["xl/charts/odf1-1.xml", 'val="col"', 'val="unsupported"', "Unsupported Calc Cartesian chart type"]
  ]) {
    const entries = readZipArchiveEntries(exported);
    const xml = new TextDecoder().decode(entries.get(path!)!);
    assert.ok(xml.includes(before!));
    entries.set(path!, encode(xml.replace(before!, after!)));
    files.set("/chart.xlsx", createStoredZipArchive(Object.fromEntries(entries)));
    const previous = encode("previous output");
    files.set("/chart.pdf", previous);
    const result = await runSofficeCli(["--convert-to", "pdf", "/chart.xlsx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(error!), result.stderr);
    assert.deepEqual(files.get("/chart.pdf"), previous);
  }
});
