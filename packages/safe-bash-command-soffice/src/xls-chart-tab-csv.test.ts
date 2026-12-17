import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readXlsx } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { readCfb } from "@poe-code/spreadsheet-format-xls/biff-binary";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

// Apache POI (Apache-2.0), test-data/spreadsheet/SimpleScatterChart.xls,
// revision 52401ba0d834014c098a60873f24022ee401df3f.
// The control removes only Chart1's BOUNDSHEET and chart substream, repairing
// sheet/INDEX offsets and the CFB stream size; Sheet1's embedded chart remains.
const original = readFileSync(new URL("./fixtures/SimpleScatterChart.xls", import.meta.url));
const withoutTab = readFileSync(new URL("./fixtures/SimpleScatterChart-no-chart-tab.xls", import.meta.url));
assert.equal(createHash("sha256").update(original).digest("hex"), "514e82ceda320555fd8ecf7b72de55e4aeb3641f778c6447fb5073b50a691444");
const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

for (const route of ["sdk", "command"]) for (const chartTab of [true, false]) for (const edited of [false, true]) {
  for (const selector of ["default", "1", "2", "-1", "3", "xlsx", "pdf", "html", "cancel"]) {
    test(`chart tab CSV (${route}, tab=${chartTab}, edited=${edited}, ${selector})`, async () => {
      let input: Uint8Array = new Uint8Array(chartTab ? original : withoutTab);
      if (edited) {
        const streams = new Map(readCfb(input, context));
        const workbook = streams.get("Workbook")!.slice();
        const view = new DataView(workbook.buffer, workbook.byteOffset, workbook.byteLength);
        const offset = chartTab ? 15675 : 15657;
        assert.equal(view.getUint32(offset, true), 0x3fe00000);
        view.setUint32(offset, 0x40040000, true);
        streams.set("Workbook", workbook);
        input = writeCfb(streams, context);
      }
      const csv = !["xlsx", "pdf", "html"].includes(selector);
      const output = `/out/input${selector === "2" ? "-Chart1" : ["1", "-1", "3"].includes(selector) ? "-Sheet1" : ""}.${csv ? "csv" : selector}`;
      const saved = new TextEncoder().encode("existing destination");
      const files = new Map([["/input.xls", input], [output, saved]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xls", input);
      await mkdirFusePath(fs, "/out");
      await writeFuseFile(fs, output, saved);
      const format = !csv ? selector : ["default", "cancel"].includes(selector) ? "csv" :
        `csv:Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,${selector}`;
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xls"];
      const controller = new AbortController();
      if (selector === "cancel") controller.abort();
      let stderr = "";
      const execute = async () => route === "sdk" ? await runSofficeCli(args, files, "/", { signal: controller.signal }) :
        await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
          stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
      if (selector === "cancel") {
        await assert.rejects(execute, { name: "AbortError" });
        assert.deepEqual(route === "sdk" ? files.get(output) : await readFuseFile(fs, output), saved);
        return;
      }
      const result = await execute();
      const error = "stderr" in result ? result.stderr : stderr;
      if (selector === "xlsx" || selector === "html") {
        assert.equal(result.exitCode, 0, error);
        const outputBytes = route === "sdk" ? files.get(output)! : await readFuseFile(fs, output);
        if (selector === "xlsx") {
          const book = await readXlsx(outputBytes, context);
          assert.deepEqual(book.sheets.map(sheet => sheet.name), chartTab ? ["Sheet1", "Chart1"] : ["Sheet1"]);
          assert.deepEqual(book.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 1)?.value,
            { kind: "number", value: edited ? 2.5 : 0.5 });
        } else {
          const html = new TextDecoder().decode(outputBytes);
          assert.ok(html.includes("Sheet1") && html.includes(edited ? "2.5" : "0.5"));
        }
        assert.deepEqual(route === "sdk" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
        return;
      }
      const missing = selector === "3" || selector === "2" && !chartTab;
      const success = csv && !missing;
      if (success) assert.equal(result.exitCode, 0, error);
      else assert.notEqual(result.exitCode, 0);
      if (!csv) assert.ok(error.includes("Unsupported BIFF chart"), error);
      if (missing) assert.ok(error.includes(`Worksheet ${selector} does not exist`), error);
      const actual = route === "sdk" ? files.get(output)! : await readFuseFile(fs, output);
      assert.deepEqual(actual, success ? new TextEncoder().encode(selector === "2" ? "\n" : `X,Y\n0,${edited ? "2.5" : "0.5"}\n1,1.5\n`) : saved);
      if (selector === "-1" && chartTab) {
        const chart = route === "sdk" ? files.get("/out/input-Chart1.csv")! : await readFuseFile(fs, "/out/input-Chart1.csv");
        assert.deepEqual(chart, new TextEncoder().encode("\n"));
      }
      assert.deepEqual(route === "sdk" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
    });
  }
}

for (const route of ["sdk", "command", "sync"]) for (const existing of [false, true]) {
  test(`chart tab HTML exports current values on asynchronous routes (${route}, existing=${existing})`, async () => {
    const saved = new TextEncoder().encode("existing destination");
    const files = new Map<string, Uint8Array>([["/input.xls", original]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", original);
    await mkdirFusePath(fs, "/out");
    if (existing) { files.set("/out/input.html", saved); await writeFuseFile(fs, "/out/input.html", saved); }
    const args = ["--headless", "--convert-to", "html", "--outdir", "/out", "/input.xls"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "sdk" ? await runSofficeCli(args, files) :
      await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write() {} }
      });
    if (route !== "sync") {
      assert.equal(result.exitCode, 0);
      const output = route === "sdk" ? files.get("/out/input.html")! : await readFuseFile(fs, "/out/input.html");
      const html = new TextDecoder().decode(output);
      assert.ok(html.includes("Sheet1") && html.includes("0.5"));
      return;
    }
    assert.equal(result.exitCode, 1);
    assert.deepEqual(files.get("/out/input.html"), existing ? saved : undefined);
  });
}

for (const cat of [false, true]) test(`chart tab text extraction remains cell-only (cat=${cat})`, async () => {
  const files = new Map<string, Uint8Array>([["/input.xls", original]]);
  const result = await runSofficeCli(cat ? ["--cat", "/input.xls"] : ["--convert-to", "txt", "/input.xls"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(cat ? result.stdout : new TextDecoder().decode(files.get("/input.txt")), "X\tY\n0\t0.5\n1\t1.5\n");
});
