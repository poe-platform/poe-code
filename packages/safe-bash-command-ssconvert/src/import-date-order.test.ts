import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("preserves mixed-column day-first text across CSV and XLSX conversion", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = "key,value\nshipped,29/2/2024\nreceived,29.02.2024\nordered,3/4/2024\nref,INV-7\n";
  const expected = "key,value\nshipped,29/2/2024\nreceived,29.02.2024\nordered,2024/03/04\nref,INV-7\n";
  await writeFuseFile(fs, "/dates.csv", new TextEncoder().encode(input));
  const context: CapabilityContext = { signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "en_US.UTF-8", timezone: "UTC" }, limits: defaultSsconvertLimits };
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    for (const args of [["dates.csv", "dates.xlsx"], ["dates.xlsx", "back.csv"], ["dates.csv", "direct.csv"]]) {
      const errors: string[] = [];
      const result = await createSsconvertCommand({ formats: [csvFormat, xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: { LC_ALL: "en_US.UTF-8" }, fs: fs,
        ...createCommandArguments(args), signal: context.signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
    }
    const book = await readXlsx(await readFuseFile(fs, "/dates.xlsx"), context);
    const cells = book.sheets[0]!.cells.filter(cell => cell.column === 1);
    expect(cells.map(cell => cell.value)).toEqual([
      { kind: "string", value: "value" },
      { kind: "string", value: "29/2/2024" },
      { kind: "string", value: "29.02.2024" },
      { kind: "number", value: 45355 },
      { kind: "string", value: "INV-7" }
    ]);
    for (const row of [1, 2]) expect(cells[row]!.format ?? "General").toBe("General");
    expect(cells[3]!.format).toBe("m/d/yyyy");
    for (const filename of ["back.csv", "direct.csv"])
      expect(new TextDecoder().decode(await readFuseFile(fs, "/" + filename))).toBe(expected);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/dates.csv"))).toBe(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
