import { readFileSync } from "node:fs";
import { read, utils, write } from "@e965/xlsx";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

const arithmetic = new Uint8Array(readFileSync(new URL("./fixtures/memory-budget/arithmetic.xlsx", import.meta.url)));

it.each([
  { limit: undefined, outcome: "success" },
  { limit: 1048576, outcome: "success" },
  { limit: 1048576, cacheBytes: 65536, outcome: "success" },
  { limit: 65536, outcome: "memory" },
  { limit: 16384, outcome: "memory" },
  { limit: 16383, outcome: "memory" },
  { limit: 0, outcome: "memory" },
  { limit: 1048576, cacheBytes: 2097152, outcome: "memory" },
  { limit: 1048576, outcome: "error" },
  { limit: 1048576, outcome: "cancel" }
])("shares caller memory and preserves workbook publication: %j", async ({ limit, cacheBytes, outcome }) => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const keep = new TextEncoder().encode("KEEP-EXACT"), reason = new Error("caller memory limit");
  let live = 0, peak = 0;
  const reserve = vi.fn((bytes: number) => {
    if (live + bytes > limit!) throw reason;
    live += bytes; peak = Math.max(peak, live);
    let released = false;
    return () => { expect(released).toBe(false); released = true; live -= bytes; };
  });
  await writeFuseFile(fs, "/input.xlsx", arithmetic);
  await writeFuseFile(fs, "/output.xlsx", keep);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  // Fail after retained input has been admitted and before output publication.
  const random = { next() {
    expect(live).toBeGreaterThan(0);
    if (outcome === "cancel") controller.abort(reason);
    else throw reason;
    return 0;
  } };
  try {
    const running = createSsconvertCommand({ formats: [xlsxFormat], random,
      ...(cacheBytes === undefined ? {} : { workingFiles: { cacheBytes } })
    }).execute({ command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", ...(outcome === "error" || outcome === "cancel" ? ["--set", "A1==RAND()"] : []), "input.xlsx", "output.xlsx"]),
      signal: controller.signal, ...(limit === undefined ? {} : { memoryBudget: { reserve } }),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(close) { cleanups.push(close); }
    });
    if (outcome === "success") {
      expect((await running).exitCode, errors.join("")).toBe(0);
      const input = Object.values(read(arithmetic.slice()).Sheets)[0]!;
      const saved = Object.values(read(await readFuseFile(fs, "/output.xlsx")).Sheets)[0]!;
      for (let row = 1; row <= 128; row++) {
        const a = Number(input[`A${row}`]!.v), b = Number(input[`B${row}`]!.v), c = Number(input[`C${row}`]!.v);
        const expected = [a + b * c, a + b + c, Math.min(a, b, c), Math.max(a, b, c), Math.abs(a), 3, ((a % b) + b) % b];
        for (let column = 0; column < 7; column++) {
          const address = `${"DEFGHIJ"[column]}${row}`;
          expect(saved[address]).toMatchObject({ t: "n", v: expected[column], f: input[address]!.f });
        }
      }
    } else {
      await expect(running).rejects.toBe(reason);
      expect(await readFuseFile(fs, "/output.xlsx")).toEqual(keep);
    }
    if (limit !== undefined) {
      expect(reserve).toHaveBeenCalled();
      expect(peak).toBeLessThanOrEqual(limit);
    }
    expect(live).toBe(0);
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(arithmetic);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.xlsx", "output.xlsx"]);
  } finally {
    for (const close of cleanups.reverse()) await close();
    await fs.destroy?.();
  }
});

it.each(["MAKEARRAY", "MAP"])("preserves %s values and expressions under a shared memory allowance", async name => {
  const source = utils.book_new(), sheet = utils.aoa_to_sheet([[999]]), range = "A1:D4";
  const formula = name === "MAKEARRAY"
    ? "_xlfn.MAKEARRAY(4,4,_xlfn.LAMBDA(_xlpm.r,_xlpm.c,_xlpm.r*100+_xlpm.c))"
    : "_xlfn.MAP(_xlfn.SEQUENCE(4,4),_xlfn.SEQUENCE(4,4,10),_xlfn.LAMBDA(_xlpm.x,_xlpm.y,_xlpm.x+_xlpm.y))";
  utils.sheet_set_array_formula(sheet, range, formula);
  utils.book_append_sheet(source, sheet, "S");
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  let live = 0, peak = 0;
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false })));
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs, ...createCommandArguments(["--recalc", "input.xlsx", "output.xlsx"]),
      signal: new AbortController().signal, memoryBudget: { reserve(bytes) {
        if (live + bytes > 1048576) throw new Error("caller memory limit");
        live += bytes; peak = Math.max(peak, live);
        return () => { live -= bytes; };
      } }, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
      registerCleanup(close) { cleanups.push(close); }
    });
    expect(result.exitCode).toBe(0);
    const saved = read(await readFuseFile(fs, "/output.xlsx"), { xlfn: true }).Sheets.S!;
    expect(saved.A1).toMatchObject({ f: formula, F: range });
    for (let row = 0; row < 4; row++) for (let column = 0; column < 4; column++)
      expect(saved[utils.encode_cell({ r: row, c: column })]).toMatchObject({ t: "n", F: range,
        v: name === "MAKEARRAY" ? (row + 1) * 100 + column + 1 : 2 * (row * 4 + column) + 11 });
    expect(peak).toBeGreaterThan(16384);
    expect(live).toBe(0);
  } finally {
    for (const close of cleanups.reverse()) await close();
    await fs.destroy?.();
  }
});
