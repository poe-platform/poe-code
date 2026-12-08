import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Apache POI 52401ba0/test-data/spreadsheet/47813.xlsx, with only Chart visible
// and selected. The bar chart references the hidden Numbers worksheet.
const original = readFileSync(new URL("./fixtures/chart-only.xlsx", import.meta.url));
for (const chartOnly of [true, false]) for (const route of ["sdk", "command"]) for (const format of ["pdf", "html", "xlsx"]) for (const existing of [false, true]) {
  test(`rejects unsupported chartsheet without output loss (${chartOnly}, ${route}, ${format}, existing=${existing})`, async () => {
    const entries = readZipArchiveEntries(original);
    if (!chartOnly) entries.set("xl/workbook.xml", new TextEncoder().encode(
      new TextDecoder().decode(entries.get("xl/workbook.xml")).split('state="hidden"').join('state="visible"')));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const path = `/out/input.${format}`, previous = new TextEncoder().encode("existing output");
    const files = new Map([["/input.xlsx", input]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.xlsx", input);
    await fs.mkdir("/out");
    if (existing) { files.set(path, previous); await fs.writeFile(path, previous); }
    const args = ["--convert-to", format, "--outdir", "/out", "/input.xlsx"];
    let stderr = "", stdout = "";
    const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs:fs.fuse!, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.match("stderr" in result ? result.stderr : stderr, /chart sheets|worksheet drawing/i);
    assert.equal("stdout" in result ? result.stdout : stdout, "");
    if (route === "sdk") {
      assert.deepEqual(files.get(path), existing ? previous : undefined);
      assert.deepEqual(files.get("/input.xlsx"), input);
    } else {
      if (existing) assert.deepEqual(await fs.readFile(path), previous);
      else await assert.rejects(fs.readFile(path));
      assert.deepEqual(await fs.readFile("/input.xlsx"), input);
    }
  });
}
