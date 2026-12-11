import { readFile } from "node:fs/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { read } from "@e965/xlsx";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("saves Bessel boolean errors and numeric controls through ssconvert --recalc", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL("./fixtures/bessel-booleans.xlsx", import.meta.url)));
  await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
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
    const before = read(input.slice(), { sheetStubs: true }).Sheets.Checks!;
    const after = read(await readFuseFile(fs, "/result.xlsx")).Sheets.Checks!;
    for (const [address, cell] of Object.entries(before)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(after[address]!.f).toBe(cell.f);
      else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    for (const [column, value] of [["C", .5652], ["D", .4401], ["E", .6019], ["F", -.7812]] as const) {
      expect(after[`${column}2`]).toMatchObject({ t: "e", v: 15 }); // #VALUE!
      expect(after[`${column}3`]).toMatchObject({ t: "n", v: expect.closeTo(value, 4) });
      expect(after[`${column}4`]).toMatchObject({ t: "n", v: value });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
