import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { readXlsx } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, MPL-2.0:
// chart2/qa/extras/chart2dump/data/percent_stacked_column_chart.ods (unmodified).
// SHA256: 84cd4f898787996eb4bd707c5ae177a3682bd46b52cd7589b90a7288a13bda14.
const original = readFileSync(new URL("./fixtures/percent-stacked-column-chart.ods", import.meta.url));
const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

for (const percentage of [true, false]) it(`preserves the full workbook and ${percentage ? "percentage-stacked" : "clustered"} chart through both APIs`, async () => {
  const entries = readZipArchiveEntries(original);
  if (!percentage) entries.set("Object 1/content.xml", new TextEncoder().encode(
    new TextDecoder().decode(entries.get("Object 1/content.xml")!).replace('chart:percentage="true"', 'chart:percentage="false"')));
  const input = percentage ? original : createStoredZipArchive(Object.fromEntries(entries));
  const source = (await readOdf(input, context)).sheets[0]!;
  let reference: Uint8Array | undefined;
  for (const route of ["async", "command"]) {
    const previous = new TextEncoder().encode("existing XLSX output");
    const files = new Map([["/input.ods", input], ["/out/input.xlsx", previous]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    await mkdirFusePath(fs, "/out", { recursive: true });
    await writeFuseFile(fs, "/out/input.xlsx", previous);
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "async" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
    if (reference) assert.deepEqual(readZipArchiveEntries(output), readZipArchiveEntries(reference), "both APIs export identical workbook contents");
    reference = output;
    const reopened = await readXlsx(output, context);
    assert.equal(reopened.sheets.length, 1);
    const sheet = reopened.sheets[0]!;
    assert.equal(sheet.name, "Mo_példa_06_a");
    const populated = source.cells.filter(cell => cell.value.kind !== "blank" || cell.formula);
    assert.equal(populated.length, 72);
    assert.equal(sheet.cells.filter(cell => cell.formula).length, 38);
    for (const cell of populated) {
      const exported = sheet.cells.find(other => other.row === cell.row && other.column === cell.column);
      assert.ok(exported, `missing cell ${cell.row},${cell.column}`);
      assert.deepEqual(exported.cachedResult ?? exported.value, cell.cachedResult ?? cell.value);
      assert.equal(exported.formula, cell.formula);
    }
    const chart = new TextDecoder().decode(readZipArchiveEntries(output).get("xl/charts/odf1-1.xml")!);
    assert.ok(chart.includes(`<c:grouping val="${percentage ? "percentStacked" : "clustered"}"`));
    assert.equal(chart.includes('<c:overlap val="100"'), percentage);
    for (const row of [11, 12, 13, 14]) assert.ok(chart.includes(`'Mo_példa_06_a'!$E$${row}:$G$${row}`));
    assert.ok(chart.includes('<a:pattFill prst="lgGrid"'));
    assert.ok(Buffer.from(route === "async" ? files.get("/input.ods")! : await readFuseFile(fs, "/input.ods")).equals(input));
  }
});

it("keeps unsupported hatch failures atomic through both APIs", async () => {
  const entries = readZipArchiveEntries(original);
  entries.set("Object 1/styles.xml", new TextEncoder().encode(
    new TextDecoder().decode(entries.get("Object 1/styles.xml")!).replace('draw:style="double"', 'draw:style="triple"')));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  for (const existing of [false, true]) for (const route of ["async", "command"]) {
    const previous = new TextEncoder().encode("existing XLSX output");
    const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    if (existing) {
      files.set("/out/input.xlsx", previous);
      await mkdirFusePath(fs, "/out", { recursive: true });
      await writeFuseFile(fs, "/out/input.xlsx", previous);
    }
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(("stderr" in result ? result.stderr : stderr).includes("unsupported chart hatch"));
    assert.deepEqual(route === "async" ? files.get("/out/input.xlsx") : await readFuseFile(fs, "/out/input.xlsx").catch(() => undefined), existing ? previous : undefined);
    assert.ok(Buffer.from(route === "async" ? files.get("/input.ods")! : await readFuseFile(fs, "/input.ods")).equals(input));
  }
});
