import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core (MPL-2.0), sc/qa/unit/data/ods/tdf123225_pivotTable_row_col_items.ods,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
const original = new Uint8Array(readFileSync(new URL("./fixtures/pivot-row-col-items.ods", import.meta.url)));
assert.equal(createHash("sha256").update(original).digest("hex"), "00078bc801924bb5a295bdd6e816d371ab35d01e4eab5dde5f666f38335337b3");
// Identical package except removal of the data-pilot-tables subtree from content.xml.
const control = new Uint8Array(readFileSync(new URL("./fixtures/pivot-row-col-items-control.ods", import.meta.url)));
const decoder = new TextDecoder();

for (const route of ["map", "command"]) {
  const input = original;
  for (const existing of [false, true]) test(`ODS pivot exports its current values (${route}, existing=${existing})`, async () => {
    const saved = new TextEncoder().encode("existing output");
    const files = new Map<string, Uint8Array>([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    await mkdirFusePath(fs, "/out");
    if (existing) { files.set("/out/input.xlsx", saved); await writeFuseFile(fs, "/out/input.xlsx", saved); }
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
    let stderr = "", stdout = "";
    const result = route === "map" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
      stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.ok(("stdout" in result ? result.stdout : stdout).includes("input.xlsx"));
    const output = route === "map" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
    const sheets = readZipArchiveEntries(output);
    const pivot = decoder.decode(sheets.get("xl/worksheets/sheet2.xml"));
    for (const total of [1711, 2663, 3243, 3657, 11274]) assert.ok(pivot.includes(`<v>${total}</v>`), String(total));
    assert.deepEqual(route === "map" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
  });
}

for (const format of ["xlsx", "pdf", "html", "csv", "csv:Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,1", "csv:Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,2"]) {
  test(`ODS pivot value exports and no-pivot control (${format})`, async () => {
    let expected: Uint8Array | undefined;
    for (const input of format === "xlsx" ? [control] : [control, original]) {
      const files = new Map([["/input.ods", input]]);
      const result = await runSofficeCli(["--convert-to", format, "/input.ods"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = [...files].find(([path]) => path !== "/input.ods")![1];
      assert.ok(output.length > 0);
      if (expected) assert.deepEqual(output, expected, "pivot metadata does not affect value export");
      expected = output;
      assert.deepEqual(files.get("/input.ods"), input);
    }
  });
}
