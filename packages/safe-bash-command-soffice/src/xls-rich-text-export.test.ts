import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readCfb, readBiffRecords } from "@poe-code/spreadsheet-format-xls/biff-binary";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice-generated controls: identical Arial styling, with/without mixed bold runs.
for (const fixture of ["rich-ascii", "flat-run", "empty"]) for (const format of ["csv", "html"]) {
  for (const route of ["map", "file", "command"]) test(`XLS ${fixture} preserves text in ${format} (${route})`, async () => {
    let input = readFileSync(new URL(`./fixtures/${fixture === "empty" ? "flat-run" : fixture}.xls`, import.meta.url));
    if (fixture === "empty") {
      const context = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
        environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
      const streams = readCfb(input, context), workbook = streams.get("Workbook")!;
      const view = new DataView(workbook.buffer, workbook.byteOffset, workbook.byteLength);
      let replaced = 0;
      for (const record of readBiffRecords(workbook, context)) if (record.opcode === 0xfd) {
        // Replace the sole LABELSST with a styled BLANK, preserving record offsets.
        view.setUint16(record.offset, 0x201, true);
        replaced++;
      }
      assert.equal(replaced, 1);
      input = Buffer.from(writeCfb(streams, context));
    }
    const destination = `/out/input.${format}`, seed = new TextEncoder().encode("existing destination");
    const files = new Map([["/input.xls", input], [destination, seed]]);
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.xls", input);
    await mkdirFusePath(filesystem, "/out");
    await writeFuseFile(filesystem, destination, seed);
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xls"];
    let stderr = "";
    const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "map" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {
      filesystem:filesystem, ...io
    }) : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs:filesystem,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = new TextDecoder().decode(route === "map" ? files.get(destination)! : await readFuseFile(filesystem, destination));
    if (format === "csv") assert.equal(output, fixture === "empty" ? "\n" : "Date:91 Year06 M17\n");
    else assert.equal(output.includes("Date:91 Year06 M17"), fixture !== "empty", output);
    assert.ok(input.equals(route === "map" ? files.get("/input.xls")! : await readFuseFile(filesystem, "/input.xls")));
  });
}
