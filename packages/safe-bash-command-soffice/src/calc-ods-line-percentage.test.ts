import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage, type PdfPathSegment } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/chart2dump/data/percent_stacked_line_chart_lines_and_points.ods.
// SHA256: 3ff84e91e114500c30a7092b132b8aca71a6c47958a3c2121ba9dcbdf889f472.
const original = readFileSync(new URL("./fixtures/percent-stacked-line-chart.ods", import.meta.url));
for (const percentage of [true, false]) for (const quantity of [88, 176]) {
  it(`renders live ODS lines with percentage=${percentage}, quantity=${quantity}`, async t => {
    const entries = readZipArchiveEntries(original);
    for (const [path, before, after] of [
      ["Object 2/content.xml", 'chart:percentage="true"', `chart:percentage="${percentage}"`],
      ["content.xml", 'table:formula="of:=[.B3]*[.$B11]"', quantity === 88 ? 'table:formula="of:=[.B3]*[.$B11]"' : ""],
      ["content.xml", 'office:value="4399120"', `office:value="${quantity * 49990}"`]
    ]) entries.set(path!, new TextEncoder().encode(new TextDecoder().decode(entries.get(path!)!).replace(before!, after!)));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const ticks = new Map<string, number>();
    const labels: string[] = [], lines: PdfPathSegment[][] = [];
    const drawPath = PdfPage.prototype.drawPath, drawText = PdfPage.prototype.drawText;
    t.mock.method(PdfPage.prototype, "drawPath", function (this: PdfPage, ...args: Parameters<typeof drawPath>) {
      if (args[0].length === 4 && args[0].every(segment => segment.kind === "move" || segment.kind === "line")) lines.push([...args[0]]);
      return drawPath.apply(this, args);
    });
    t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
      labels.push(args[0].trim());
      ticks.set(args[0].trim(), args[1].y + 3);
      return drawText.apply(this, args);
    });
    let reference: Uint8Array | undefined;
    for (const route of ["cli", "command"]) {
      labels.length = 0; lines.length = 0;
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
      for (const label of ["1. quarter", "2. quarter", "3. quarter", "4. quarter", "Inkjet", "Leser", "Multifunction", "Picture"])
        assert.ok(labels.includes(label), `retains ${label}`);
      assert.ok(labels.includes(percentage ? "100.00%" : "15,000,000 Ft"), `value axis uses the correct units: ${labels.join(" | ")}`);
      assert.equal(lines.length, 4, "four series remain in source order");
      const revenue = [[quantity * 49990, 8098380, 4799040, 6448710], [3149650, 4499500, 5399400, 7919120],
        [1599800, 4399450, 3199600, 7999000], [2504850, 5009700, 7514550, 10019400]];
      const bottom = ticks.get(percentage ? "0.00%" : "- Ft")!, top = ticks.get(percentage ? "100.00%" : "15,000,000 Ft")!;
      assert.ok(Number.isFinite(bottom) && Number.isFinite(top), JSON.stringify([...ticks]));
      for (let series = 0; series < 4; series++) for (let quarter = 0; quarter < 4; quarter++) {
        const point = lines[series]![quarter]!;
        assert.ok(point.kind === "move" || point.kind === "line");
        const total = revenue.reduce((sum, row) => sum + row[quarter]!, 0);
        const expected = percentage ? revenue.slice(0, series + 1).reduce((sum, row) => sum + row[quarter]!, 0) / total
          : revenue[series]![quarter]! / 15000000;
        assert.ok(Math.abs((point.y - bottom) / (top - bottom) - expected) < 0.00001, `series ${series}, quarter ${quarter}: live ${percentage ? "cumulative share" : "revenue"}`);
      }
      assert.deepEqual(files.get("/input.ods"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
    }
  });
}
