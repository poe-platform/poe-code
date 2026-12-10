import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["sync", "async", "file", "command"]) {
  for (const [filename, name, separator] of [
    ["sales_2024.csv", "sales_2024", ","],
    ["sales.2024.TSV", "sales.2024", "\t"],
    ["sales_2024.txt", "sales_2024", "\t"],
    ['Sales & "Q4" <2024>.csv', 'Sales & "Q4" <2024>', ","],
    ["売上 2024.csv", "売上 2024", ","]
  ] as const) it(`names imported ${filename} worksheet after the source (${route})`, async () => {
    const source = new TextEncoder().encode([["region", "total"], ["north", "10"], ["south", "20"]]
      .map(row => row.join(separator)).join("\n") + "\n");
    const path = `/inputs/${filename}`;
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/exports", path];
    const files = new Map([[path, source]]), filesystem = createMemoryFuseFileSystem();
    await mkdirFusePath(filesystem, "/inputs");
    await writeFuseFile(filesystem, path, source);
    const sinks = { stdout: { async write() {} }, stderr: { async write() {} } };
    const result = await (route === "command" ? createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs:filesystem, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    }) : route === "file" ? runSofficeFileCli(args, { filesystem:filesystem, ...sinks })
      : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
    assert.equal(result.exitCode, 0);
    const output = route === "command" || route === "file"
      ? await readFuseFile(filesystem, `/exports/${name}.xlsx`) : files.get(`/exports/${name}.xlsx`)!;
    const workbook = XLSX.read(output, { type: "array" });
    assert.deepEqual(workbook.SheetNames, [name]);
    assert.equal(XLSX.utils.sheet_to_csv(workbook.Sheets[name]!), "region,total\nnorth,10\nsouth,20");
  });
}

for (const run of [runSofficeCliSync, runSofficeCli]) {
  it(`calculates formulas referring to the imported worksheet (${run.name})`, async () => {
    const files = new Map([["/sales_2024.csv", new TextEncoder().encode("value\n10\n=sales_2024!A2*2\n")]]);
    const result = await run(["--convert-to", "xlsx", "/sales_2024.csv"], files);
    assert.equal(result.exitCode, 0);
    const workbook = XLSX.read(files.get("/sales_2024.xlsx")!, { type: "array" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]!]!;
    assert.equal(sheet.A3!.f, "sales_2024!A2*2");
    assert.equal(sheet.A3!.v, 20);
  });
}
