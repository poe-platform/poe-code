import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Apache POI (Apache-2.0), test-data/spreadsheet/44010-SingleChart.xls,
// revision 52401ba0d834014c098a60873f24022ee401df3f.
const original = readFileSync(new URL("./fixtures/44010-SingleChart.xls", import.meta.url));
assert.equal(createHash("sha256").update(original).digest("hex"), "ada058980e702715d28204ef2001aca2e53c35c2b1d3668f19c7a40ac1886ee0");

for (const route of ["buffered", "command"]) for (const hidden of [false, true]) {
  for (const format of ["pdf", "xlsx"]) for (const existing of [false, true]) {
    test(`XLS chart sheet preserves editable cells or rejects unsupported PDF (${route}, ${hidden ? "hidden" : "visible"}, ${format}, existing=${existing})`, async () => {
      const input = new Uint8Array(original);
      // Change the line-chart record to an unsupported pie chart.
      assert.equal(input[13155], 0x18);
      input[13155] = 0x19;
      // Only Graph2's BOUNDSHEET visibility changes in the hidden control.
      assert.equal(input[5705], 0);
      if (hidden) input[5705] = 1;
      const output = `/out/input.${format}`, saved = new TextEncoder().encode("existing output");
      const files = new Map<string, Uint8Array>([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xls", input);
      await mkdirFusePath(fs, "/out");
      if (existing) { files.set(output, saved); await writeFuseFile(fs, output, saved); }
      const args = ["--convert-to", format, "--outdir", "/out", "/input.xls"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (format === "xlsx") {
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const bytes = route === "buffered" ? files.get(output)! : await readFuseFile(fs, output);
        const entries = readZipArchiveEntries(bytes);
        assert.ok(new TextDecoder().decode(entries.get("xl/workbook.xml")).includes('name="Graph2"'));
        assert.ok(new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")).includes("<v>"));
        assert.deepEqual(route === "buffered" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
        return;
      }
      assert.equal(result.exitCode, 1);
      assert.ok(("stderr" in result ? result.stderr : stderr).includes("Unsupported BIFF chart"));
      if (existing) assert.deepEqual(route === "buffered" ? files.get(output) : await readFuseFile(fs, output), saved);
      else if (route === "buffered") assert.equal(files.has(output), false);
      else assert.deepEqual(await readFuseDirectory(fs, "/out"), []);
      assert.deepEqual(route === "buffered" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
    });
  }
}
