import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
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
  for (const output of [exported, files.get("/again/input.xlsx")!]) {
    const sheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")!));
    const formulas = sheet.children.find(node => node.localName === "sheetData")!.children
      .flatMap(row => row.children).filter(cell => cell.children.some(node => node.localName === "f"));
    assert.deepEqual(formulas.map(cell => [
      cell.attributes.find(attribute => attribute.localName === "r")?.value,
      cell.children.find(node => node.localName === "f")?.text
    ]), Array.from({ length: 10 }, (_, index) => {
      const row = index + 1;
      return [`D${row}`, `_xlfn.PDURATION(A${row},B${row},C${row})`];
    }));
  }
});
