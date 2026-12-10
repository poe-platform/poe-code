import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Reduced from LibreOffice core (MPL-2.0), revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// sc/qa/unit/data/ods/tdf134161.ods. Native Calc keeps the same cell positions for both files.
for (const route of ["sdk", "command"]) it(`exports ODS saved database sorts without reordering cells (${route})`, async () => {
  let control: Uint8Array | undefined;
  for (const name of ["minimal-db-nosort.ods", "minimal-db-sort.ods"]) {
    const input = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
    const original = Uint8Array.from(input), files = new Map<string, Uint8Array>([["/input.ods", input]]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "sdk" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
    assert.deepEqual(Uint8Array.from(route === "sdk" ? files.get("/input.ods")! : await readFuseFile(fs, "/input.ods")), original);
    const entries = readZipArchiveEntries(output);
    const sheet = new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml"));
    assert.ok(!sheet.includes("sortState"));
    const table = [...entries].find(([path]) => path.startsWith("xl/tables/"));
    if (table) {
      const xml = new TextDecoder().decode(table[1]);
      assert.ok(xml.includes('ref="A1:C3"'));
      assert.ok(xml.includes('headerRowCount="0"'));
      assert.ok(!xml.includes("sortState"));
    }
    const roundtrip = new Map([["/input.xlsx", output]]);
    const csv = await runSofficeCli(["--headless", "--convert-to", "csv", "/input.xlsx"], roundtrip);
    assert.equal(csv.exitCode, 0, csv.stderr);
    assert.equal(new TextDecoder().decode(roundtrip.get("/input.csv")), "Left,,Right\n,,\nBottom,,End\n");
    if (control) assert.deepEqual(entries, readZipArchiveEntries(control));
    control = output;
  }
});
