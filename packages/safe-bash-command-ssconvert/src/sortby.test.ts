import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("recalculates live Excel SORTBY arrays through ssconvert with the published engine", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL("./fixtures/sortby.xlsx", import.meta.url)));
  await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors).toEqual([]);
    const sheet = read(await readFuseFile(fs, "/result.xlsx")).Sheets.Checks!;
    expect([sheet.D2!.v, sheet.D3!.v, sheet.D4!.v]).toEqual(["Coffee", "Tea", "Cake"]);
    expect([sheet.F2!.v, sheet.F3!.v, sheet.F4!.v]).toEqual(["Cake", "Tea", "Coffee"]);
    expect(sheet.D2).toMatchObject({ f: "SORTBY(A2:A4,B2:B4,1)", F: "D2:D4" });
    expect(sheet.F2).toMatchObject({ f: "SORTBY(A2:A4,B2:B4,-1)", F: "F2:F4" });
    const before = read(input).Sheets.Checks!;
    for (const address of ["A1", "B1", "A2", "B2", "A3", "B3", "A4", "B4"]) {
      expect(sheet[address]).toMatchObject({ t: before[address]!.t, v: before[address]!.v });
    }
    const unchanged = await readFuseFile(fs, "/input.xlsx");
    expect(unchanged.byteLength).toBe(input.byteLength);
    expect(unchanged.every((byte, index) => byte === input[index])).toBe(true);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
