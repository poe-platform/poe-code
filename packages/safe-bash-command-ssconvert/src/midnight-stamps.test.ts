import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { csvFormat } from "./formats/csv.js";

// openpyxl datetime/date cells and Excel's built-in date-time format 22.
it("exports midnight XLSX timestamps as dates in automatic CSV output", async () => {
  const fs = new MemoryFileSystem();
  const input = new Uint8Array(await readFile(new URL("./fixtures/midnight-stamps.xlsx", import.meta.url)));
  await fs.writeFile("/stamps.xlsx", input);
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, csvFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs.fuse!,
      ...createCommandArguments(["stamps.xlsx", "stamps.csv"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(new TextDecoder().decode(await fs.readFile("/stamps.csv"))).toBe(
      'midnight,2024/03/01\nafternoon,"2024/03/01 13:05:09"\n"date only",2024/03/01\n"builtin 22",2024/03/01\n'
    );
    expect(await fs.readFile("/stamps.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
