import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/chart2dump/data/percent_stacked_column_chart.ods.
// SHA256: 84cd4f898787996eb4bd707c5ae177a3682bd46b52cd7589b90a7288a13bda14.
const original = readFileSync(new URL("./fixtures/percent-stacked-column-chart.ods", import.meta.url));
for (const percentage of [true, false]) for (const quantity of [88, 176]) {
  it(`renders live ODS columns with percentage=${percentage}, quantity=${quantity}`, async t => {
    const entries = readZipArchiveEntries(original);
    for (const [path, before, after] of [
      ["Object 1/content.xml", 'chart:percentage="true"', `chart:percentage="${percentage}"`],
      ["content.xml", 'office:value="88"', `office:value="${quantity}"`]
    ]) entries.set(path!, new TextEncoder().encode(new TextDecoder().decode(entries.get(path!)!).replace(before!, after!)));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const labels: string[] = [];
    let stream = "";
    const evaluate = PdfPage.prototype.evaluateDisplayList, drawText = PdfPage.prototype.drawText;
    t.mock.method(PdfPage.prototype, "evaluateDisplayList", function (this: PdfPage, ...args: Parameters<typeof evaluate>) {
      if (this.width > 615 && this.width < 618) stream = new TextDecoder().decode(this.getRawContentStream());
      return evaluate.apply(this, args);
    });
    t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
      if (this.width > 615 && this.width < 618) labels.push(args[0].trim());
      return drawText.apply(this, args);
    });
    let reference: Uint8Array | undefined;
    for (const route of ["cli", "command"]) {
      labels.length = 0;
      const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
      let stderr = "";
      const result = route === "cli" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "cli" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
      if (reference) assert.deepEqual(output, reference);
      reference = output;
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 2);
      for (let page = 0; page < 2; page++) assert.equal(pdf.getPage(page).evaluateDisplayList().images.length, 1, "chart continues across pages");
      for (const label of ["Annaul Revenue", "Quarter", "Income (Ft)", "1. quarter", "2. quarter", "3. quarter", "Inkjet", "Leser", "Multifunction", "Picture"])
        assert.ok(labels.includes(label), `retains ${label}`);
      assert.ok(labels.includes(percentage ? "100.00%" : "10,000,000 Ft"), "value axis uses the correct units");
      const tokens = stream.split(/\s+/u), bars: { x: number; y: number; width: number; height: number }[] = [];
      for (let i = 4; i < tokens.length; i++) if (tokens[i] === "re") {
        const [x, y, width, height] = tokens.slice(i - 4, i).map(Number);
        if (x! < 500 && width! > 10 && width! < 100 && height! > 0) bars.push({ x: x!, y: y!, width: width!, height: height! });
      }
      assert.equal(bars.length, 12, "four series across three quarters, preserving all fill kinds");
      const revenue = [[quantity * 49990, 8098380, 4799040], [3149650, 4499500, 5399400], [1599800, 4399450, 3199600], [2504850, 5009700, 7514550]];
      const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.001, `${a} != ${b}`);
      for (let quarter = 0; quarter < 3; quarter++) {
        const column = bars.filter((_, index) => index % 3 === quarter);
        const totalHeight = column.reduce((sum, rect) => sum + rect.height, 0);
        const total = revenue.reduce((sum, row) => sum + row[quarter]!, 0);
        for (let series = 0; series < 4; series++) {
          close(column[series]!.height / totalHeight, revenue[series]![quarter]! / total);
          if (series && percentage) {
            close(column[series]!.x, column[0]!.x);
            close(column[series]!.y, column[series - 1]!.y + column[series - 1]!.height);
          } else if (series) {
            close(column[series]!.x, column[series - 1]!.x + column[series - 1]!.width);
            close(column[series]!.y, column[0]!.y);
          }
        }
        if (percentage) close(totalHeight, bars.filter((_, index) => index % 3 === 0).reduce((sum, rect) => sum + rect.height, 0));
      }
      const printed = pdf.extractText().split(/\s/u).join("").split(",").join("");
      for (const amount of [String(quantity * 49990), "3149650", "1599800", "2504850"])
        assert.ok(printed.includes(amount), `table retains ${amount}`);
    }
  });
}
