import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readXlsx } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// chart2/qa/extras/chart2dump/data/normal_column_chart.ods (unmodified).
const original = readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url));
for (const route of ["async", "command"]) for (const chart of [true, false, "unsupported", "plain"] as const) {
  it(`${route} ${chart === "unsupported" ? "rejects unsupported charts without replacing output" : chart ? `exports an ODS chart with its drawing (${chart})` : "exports the chart-free control"}`, async () => {
    const entries = readZipArchiveEntries(original);
    if (!chart) {
      const content = new TextDecoder().decode(entries.get("content.xml")!);
      const start = content.indexOf("<draw:frame "), end = content.indexOf("</draw:frame>", start);
      assert.ok(start >= 0 && end > start);
      // Preserve every namespace and embedded ZIP member; remove only the frame.
      entries.set("content.xml", new TextEncoder().encode(content.slice(0, start) + content.slice(end + "</draw:frame>".length)));
    }
    if (chart === "unsupported") {
      const content = new TextDecoder().decode(entries.get("Object 1/content.xml")!);
      entries.set("Object 1/content.xml", new TextEncoder().encode(content.split('chart:class="chart:bar"').join('chart:class="chart:circle"')));
    }
    if (chart === "plain") {
      const content = new TextDecoder().decode(entries.get("Object 1/content.xml")!);
      const start = content.indexOf('<style:style style:name="ch7"'), end = content.indexOf('</style:style>', start);
      assert.ok(start >= 0 && end > start);
      const axis = content.slice(start, end).replace('style:data-style-name="N137"', 'style:data-style-name="N0"')
        .replace('chart:link-data-style-to-source="true"', 'chart:link-data-style-to-source="false"');
      entries.set("Object 1/content.xml", new TextEncoder().encode(content.slice(0, start) + axis + content.slice(end)));
    }
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
    for (const existing of [false, true]) {
      const previous = new TextEncoder().encode("existing XLSX");
      if (existing) {
        files.set("/out/input.xlsx", previous);
        await mkdirFusePath(fs, "/out", { recursive: true });
        await writeFuseFile(fs, "/out/input.xlsx", previous);
      }
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      const output = route === "async" ? files.get("/out/input.xlsx") : await readFuseFile(fs, "/out/input.xlsx").catch(() => undefined);
      if (chart === "unsupported") {
        assert.notEqual(result.exitCode, 0);
        assert.ok(("stderr" in result ? result.stderr : stderr).includes("ODF drawing"));
        assert.deepEqual(output, existing ? previous : undefined);
        continue;
      }
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const exported = readZipArchiveEntries(output!);
      assert.ok(exported.has("xl/worksheets/sheet1.xml"));
      const reopened = await readXlsx(output!, { signal: new AbortController().signal, own() {},
        limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } });
      for (const [column, edge] of [[0, "Left"], [1, "Right"]] as const) {
        const cell = reopened.sheets[0]!.cells.find(cell => cell.row === 9 && cell.column === column);
        assert.ok(cell, `Missing blank cell at row 10, column ${column + 1}`);
        assert.deepEqual(cell.value, { kind: "blank" });
        const border = metadataNode(cell.style?.gnumeric)?.children.find(node => node.name === "StyleBorder");
        assert.equal(border?.children.find(node => node.name === edge)?.attributes.Style, "2");
        assert.equal(border?.children.find(node => node.name === edge)?.attributes.Color, "0:0:0");
      }
      assert.ok(new TextDecoder().decode(exported.get("xl/worksheets/sheet1.xml")!).includes("<f"));
      assert.equal([...exported.keys()].some(path => path.startsWith("xl/charts/")), Boolean(chart));
      if (chart) {
        const chartXml = new TextDecoder().decode(exported.get("xl/charts/odf1-1.xml")!);
        const axis = chartXml.slice(chartXml.indexOf("<c:valAx>"), chartXml.indexOf("</c:valAx>"));
        assert.ok(axis.includes(chart === "plain" ? 'formatCode="General" sourceLinked="0"' : '#,##0'));
        if (chart === true) {
          assert.ok(axis.includes('sourceLinked="1"'));
          assert.ok(axis.includes('Ft'));
          assert.ok(axis.includes('-'));
        }
        const reference = new Map([["/input.ods", original]]);
        assert.equal((await runSofficeCli(args, reference)).exitCode, 0);
        const originalExport = readZipArchiveEntries(reference.get("/out/input.xlsx")!);
        for (const path of ["xl/worksheets/sheet1.xml", "xl/styles.xml"]) assert.deepEqual(exported.get(path), originalExport.get(path));
        assert.ok(chartXml.includes("Annaul Revenue"));
        assert.ok(chartXml.includes("$E$11:$G$11"));
        assert.ok(exported.has("xl/drawings/odf1.xml"));
      }
      assert.deepEqual(route === "async" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
    }
  });
}
