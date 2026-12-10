import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { csvFormat } from "./formats/csv.js";

// openpyxl datetime/date cells and Excel's built-in date-time format 22.
it("exports midnight XLSX timestamps as dates in automatic CSV output", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL("./fixtures/midnight-stamps.xlsx", import.meta.url)));
  await writeFuseFile(fs, "/stamps.xlsx", input);
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, csvFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["stamps.xlsx", "stamps.csv"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/stamps.csv"))).toBe(
      'midnight,2024/03/01\nafternoon,"2024/03/01 13:05:09"\n"date only",2024/03/01\n"builtin 22",2024/03/01\n'
    );
    expect(await readFuseFile(fs, "/stamps.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
