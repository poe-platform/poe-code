import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

// LibreOffice sc/qa/unit/data/xls/pivottable_rowcolpage_field_filter.xls,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
const original = new Uint8Array(readFileSync(new URL("../../spreadsheet-format-xls/src/fixtures/pivottable_rowcolpage_field_filter.xls", import.meta.url)));
assert.equal(createHash("sha256").update(original).digest("hex"), "ef4b6dc5cdd331a9fbae2d84226c0dd68fd4a416d8f1247bfb3abf998a6615d3");
// Bypass the separate OBJ subrecord length parser limitation without changing pivot records.
const normalized = new Uint8Array(original);
normalized.set([0x14, 0], 21352);
assert.equal(createHash("sha256").update(normalized).digest("hex"), "e24a9db8a1db0a74c1b68115ab1d2bbf4181840634d67155552790e00db6261e");
const decoder = new TextDecoder();

for (const route of ["map", "command"]) for (const [name, input] of [["original", original], ["normalized", normalized]] as const) {
  for (const existing of [false, true]) test(`XLS pivot refuses editable export (${route}, ${name}, existing=${existing})`, async () => {
    const saved = new TextEncoder().encode("existing output");
    const files = new Map<string, Uint8Array>([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input);
    await mkdirFusePath(fs, "/out");
    if (existing) { files.set("/out/input.xlsx", saved); await writeFuseFile(fs, "/out/input.xlsx", saved); }
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.xls"];
    let stderr = "", stdout = "";
    const result = route === "map" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
      stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(("stderr" in result ? result.stderr : stderr).includes("Unsupported BIFF pivot"));
    assert.equal("stdout" in result ? result.stdout : stdout, "");
    if (existing) assert.deepEqual(route === "map" ? files.get("/out/input.xlsx") : await readFuseFile(fs, "/out/input.xlsx"), saved);
    else if (route === "map") assert.equal(files.has("/out/input.xlsx"), false);
    else assert.deepEqual(await readFuseDirectory(fs, "/out"), []);
    assert.deepEqual(route === "map" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
  });
  test(`XLS pivot retains CSV values (${route}, ${name})`, async () => {
    const files = new Map<string, Uint8Array>([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input);
    const args = ["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,1", "/input.xls"];
    let stderr = "";
    const result = route === "map" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const csv = decoder.decode(route === "map" ? files.get("/input-Sheet2.csv") : await readFuseFile(fs, "/input-Sheet2.csv"));
    assert.ok(csv.split("\n").includes("1,4270"), csv);
    assert.deepEqual(route === "map" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
  });
}
