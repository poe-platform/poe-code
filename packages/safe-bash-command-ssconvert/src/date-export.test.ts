import { read, utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";

it.each(["csv", "xlsx"])("keeps standard DATE formulas from %s through --set and cache-free recalculation", async format => {
  const fs = createMemoryFuseFileSystem();
  const cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/dates.csv", new TextEncoder().encode(
    '"year","date","next"\n"2024","=DATE(A2,2,29)","=B2+1"\n'
  ));
  if (format === "xlsx") {
    const original = utils.book_new();
    const sheet = utils.aoa_to_sheet([["year", "date", "next"], [2024]]);
    sheet.B2 = { t: "n", f: "DATE(A2,2,29)" };
    sheet.C2 = { t: "n", f: "B2+1" };
    sheet["!ref"] = "A1:C2";
    utils.book_append_sheet(original, sheet, "Dates");
    await writeFuseFile(fs, "/dates.xlsx", write(original, { type: "buffer", bookType: "xlsx" }));
  }
  try {
    for (const [args, year, serial] of [
      [["--recalc", `dates.${format}`, "original.xlsx"], 2024, 45351],
      [["--recalc", "uncached.xlsx", "recalculated.xlsx"], 2024, 45351],
      [["--recalc", "--set", "A2=2023", "uncached.xlsx", "edited.xlsx"], 2023, 44986],
      [["--recalc", "uncached.xlsx", "edited-recalculated.xlsx"], 2023, 44986]
    ] as const) {
      const errors: string[] = [];
      const result = await createSsconvertCommand({ formats: [csvFormat, xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments([...args]), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      const saved = read(await readFuseFile(fs, "/" + args.at(-1)!), { xlfn: true });
      const cells = saved.Sheets[saved.SheetNames[0]!]!;
      expect(cells.A2).toMatchObject({ t: "n", v: year });
      expect(cells.B2).toMatchObject({ t: "n", f: "DATE(A2,2,29)", v: serial });
      expect(cells.C2).toMatchObject({ t: "n", f: "B2+1", v: serial + 1 });
      cells.B2 = { t: "n", f: cells.B2!.f! };
      cells.C2 = { t: "n", f: cells.C2!.f! };
      const uncached = write(saved, { type: "buffer", bookType: "xlsx" });
      const inspected = read(uncached, { sheetStubs: true }).Sheets[saved.SheetNames[0]!]!;
      expect(inspected.B2?.v).toBeUndefined();
      expect(inspected.C2?.v).toBeUndefined();
      await writeFuseFile(fs, "/uncached.xlsx", uncached);
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
