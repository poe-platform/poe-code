import { read } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("keeps standard DATE formulas and dependent values through CSV export and --set", async () => {
  const fs = createMemoryFuseFileSystem();
  const cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/dates.csv", new TextEncoder().encode(
    '"year","date","next"\n"2024","=DATE(A2,2,29)","=B2+1"\n'
  ));
  try {
    for (const [args, year, serial] of [
      [["--recalc", "dates.csv", "original.xlsx"], 2024, 45351],
      [["--recalc", "--set", "A2=2023", "original.xlsx", "edited.xlsx"], 2023, 44986]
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
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
