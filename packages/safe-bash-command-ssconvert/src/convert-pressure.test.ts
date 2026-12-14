import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

// Microsoft CONVERT documents p = Pa and at = atm in either unit argument:
// https://support.microsoft.com/en-us/office/convert-function-d785bef1-808e-4aac-bdcd-666c810f9af2
it("recalculates pressure aliases through the installed engine and saves live XLSX formulas", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/convert-pressure.xlsx", import.meta.url)));
  const original = read(input.slice(), { sheetStubs: true }).Sheets.Pressure!;
  const expected = [1, 1, 1, 1, 5, 5, 1, 1, 1, 1000, "#N/A", 1] as const;
  for (let row = 2; row <= 13; row++) {
    expect(original[`E${row}`]).toMatchObject({ t: "z", f: `CONVERT(B${row},C${row},D${row})` });
  }
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/input.xlsx", input);
  try {
    const errors: string[] = [];
    const result = await createSsconvertCommand({
      formats: [xlsxFormat],
      limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
    }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "/input.xlsx", "/output.xlsx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const saved = read(await readFuseFile(fs, "/output.xlsx")).Sheets.Pressure!;
    expected.forEach((value, index) => {
      const address = `E${index + 2}`;
      expect.soft(saved[address], address).toMatchObject({
        f: original[address]!.f,
        ...(value === "#N/A" ? { t: "e", v: 42 } : { t: "n", v: expect.closeTo(value, 8) })
      });
    });
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
