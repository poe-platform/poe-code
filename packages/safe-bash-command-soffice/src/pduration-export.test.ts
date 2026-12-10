import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core sc/qa/unit/data/ods/opencl/financial/Duration.ods, MPL-2.0,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
test("exports ODS PDURATION with standard Excel names and references through command and SDK", async t => {
  t.mock.method(Date, "now", () => Date.UTC(2000, 0, 1));
  const input = await readFile(new URL("./fixtures/pduration-export.ods", import.meta.url));
  const args = ["--headless", "--convert-to", "xlsx", "/input.ods"];
  const files = new Map([["/input.ods", input as Uint8Array]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const exported = files.get("/input.xlsx")!;
  const xml = new TextDecoder().decode(readZipArchiveEntries(exported).get("xl/worksheets/sheet1.xml")!);
  for (let row = 1; row <= 10; row++) assert.ok(xml.includes(`<f>_xlfn.PDURATION(A${row},B${row},C${row})</f>`), xml);
  assert.ok(!xml.includes("G_DURATION"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ods", input);
  let stderr = "";
  const command = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(command.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), exported);
  assert.ok(input.equals(await readFuseFile(fs, "/input.ods")));
  const reexport = await runSofficeCli(["--convert-to", "xlsx", "--outdir", "/again", "/input.xlsx"], files);
  assert.equal(reexport.exitCode, 0, reexport.stderr);
  const again = new TextDecoder().decode(readZipArchiveEntries(files.get("/again/input.xlsx")!).get("xl/worksheets/sheet1.xml")!);
  for (let row = 1; row <= 10; row++) assert.ok(again.includes(`<f>_xlfn.PDURATION(A${row},B${row},C${row})</f>`), again);
});
