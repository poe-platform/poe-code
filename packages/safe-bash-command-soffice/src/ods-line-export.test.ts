import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/percent-stacked-line-chart.ods", import.meta.url));
for (const variant of ["percentage", "standard", "no-chart", "unsupported"] as const)
it(`converts ODS lines atomically through both soffice APIs: ${variant}`, async t => {
  t.mock.method(Date, "now", () => Date.UTC(2000, 0, 1));
  const entries = readZipArchiveEntries(original);
  const part = variant === "no-chart" ? "content.xml" : "Object 2/content.xml";
  let content = new TextDecoder().decode(entries.get(part)!);
  if (variant === "standard") content = content.replace('chart:percentage="true"', 'chart:percentage="false"');
  if (variant === "unsupported") content = content.replaceAll('chart:class="chart:line"', 'chart:class="chart:pie"');
  if (variant === "no-chart") {
    const start = content.indexOf("<draw:frame "), end = content.indexOf("</draw:frame>", start);
    assert.ok(start >= 0 && end > start);
    content = content.slice(0, start) + content.slice(end + "</draw:frame>".length);
  }
  entries.set(part, new TextEncoder().encode(content));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const sentinel = new TextEncoder().encode("existing destination");
  let reference: Uint8Array | undefined;
  for (const route of ["cli", "command"]) {
    const files = new Map([["/input.ods", input], ["/out/input.xlsx", sentinel]]), fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/out");
    for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "cli" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, variant === "unsupported" ? 1 : 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "cli" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
    assert.deepEqual(route === "cli" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
    if (reference) assert.deepEqual(output, reference);
    reference = output;
    if (variant === "unsupported") { assert.deepEqual(output, sentinel); continue; }
    const resultEntries = readZipArchiveEntries(output);
    const chart = resultEntries.get("xl/charts/odf1-1.xml");
    if (variant === "no-chart") assert.equal(chart, undefined);
    else {
      const xml = new TextDecoder().decode(chart);
      assert.ok(xml.includes(`<c:lineChart><c:grouping val="${variant === "percentage" ? "percentStacked" : "standard"}"`));
      const axis = xml.slice(xml.indexOf("<c:valAx>"), xml.indexOf("</c:valAx>"));
      assert.ok(axis.includes(variant === "percentage" ? "0.00%" : "Ft"));
    }
    const sheet = new TextDecoder().decode(resultEntries.get("xl/worksheets/sheet1.xml"));
    assert.equal(sheet.split("<f>").length - 1, 38);
  }
});
