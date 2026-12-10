import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, readZipArchiveEntries } from "./index.js";

const fixture = readFileSync(new URL("../../spreadsheet-format-xls/src/fixtures/FormulaRefs.xls", import.meta.url));
for (const route of ["buffered", "command"]) test(`XLS external caches survive XLSX export (${route})`, async () => {
  for (const format of ["xlsx", "csv"]) {
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xls"];
    const files = new Map([["/input.xls", fixture]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", fixture);
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.equal(result.exitCode, 0);
    const output = route === "buffered" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
    if (format === "csv") {
      assert.equal(new TextDecoder().decode(output), "Direct,112\nSame Sheet,112\nSheet Ref,112\nFile Ref,112\nURL Ref,112\n");
      continue;
    }
    const entries = readZipArchiveEntries(output), text = (path: string) => new TextDecoder().decode(entries.get(path));
    for (const [index, address, target] of [[1, "B2", "Formulas2.xls"], [2, "B1", "http://gagravarr.org/FormulaRefs.xls"]] as const) {
      const cache = text(`xl/externalLinks/externalLink${index}.xml`);
      assert.ok(cache.includes('<sheetData sheetId="0">'), cache);
      assert.ok(cache.includes(`<cell r="${address}" t="n"><v>112</v></cell>`), cache);
      assert.ok(text(`xl/externalLinks/_rels/externalLink${index}.xml.rels`).includes(`Target="${target}"`));
      assert.ok(text("xl/worksheets/sheet1.xml").includes(`[${index}]Sheet1`));
    }
    for (const index of [2, 3]) assert.ok(text(`xl/worksheets/sheet${index}.xml`).includes("<sheetData/>"));
  }
});

test("sync XLS refusal preserves the existing output", () => {
  const sentinel = new TextEncoder().encode("preserve me");
  const files = new Map([["/input.xls", fixture], ["/out/input.xlsx", sentinel]]);
  const result = runSofficeCliSync(["--convert-to", "xlsx", "--outdir", "/out", "/input.xls"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous"));
  assert.equal(files.get("/out/input.xlsx"), sentinel);
});
