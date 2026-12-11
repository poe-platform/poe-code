import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

// Uncached public IronCalc XNPV rows: text, boolean, and numeric cashflows.
it("recalculates XNPV input types through ssconvert without changing formulas or inputs", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/xnpv-input-types.xlsx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "/input.xlsx", "/output.xlsx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors).toEqual([]);
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
    const before = read(input, { sheetStubs: true }).Sheets.Cashflows!;
    const after = read(await readFuseFile(fs, "/output.xlsx")).Sheets.Cashflows!;
    expect(before.D2).toMatchObject({ t: "s", v: "hello" });
    expect(before.D3).toMatchObject({ t: "b", v: true });
    for (const [address, cell] of Object.entries(before)) {
      if (address.startsWith("!") || cell.f) continue;
      expect(after[address], address).toMatchObject({ t: cell.t, v: cell.v });
    }
    for (const row of [2, 3, 4]) {
      expect(after[`Q${row}`]).toMatchObject({
        f: before[`Q${row}`]!.f, t: row === 4 ? "n" : "e",
        v: row === 4 ? expect.closeTo(4.310013415970244, 12) : 36
      });
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
