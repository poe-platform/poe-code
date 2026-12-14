import { read, utils } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it, vi } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";

vi.hoisted(() => vi.resetModules());
// Exercise the repaired engine through the published CSV importer and real command.
vi.mock("@poe-code/spreadsheet-engine/encoding/decode", () => import(new URL("../../spreadsheet-engine/src/encoding/decode.ts", import.meta.url).href));
vi.mock("@poe-code/spreadsheet-engine/encoding/decode-source", () => import(new URL("../../spreadsheet-engine/src/encoding/decode-source.ts", import.meta.url).href));

it.each(["csv", "xlsx"])("imports UTF-7 empty shifts into %s and preserves fallback controls", async destination => {
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  const command = createSsconvertCommand({ formats: [csvFormat, xlsxFormat] });
  try {
    for (const [input, expected] of [
      ["+Z3FOrA-A+!Z", "東京A!Z"],
      ["+Z3FOrA-A+-Z", "東京A+Z"],
      ["+Z3FOrA-A+\\Z", "+Z3FOrA-A+\\Z"],
      ["+Z3FOrA-A+~Z", "+Z3FOrA-A+~Z"],
      ["+Z3FOrB-", "+Z3FOrB-"]
    ]) {
      const bytes = new TextEncoder().encode(`label,value\nrow,"${input}"\n`);
      await writeFuseFile(fs, "/input.csv", bytes);
      let stderr = "";
      const result = await command.execute({ command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments(["-E", "UTF-7", "-I", "Gnumeric_stf:stf_csvtab", "/input.csv", `/output.${destination}`]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      const output = await readFuseFile(fs, `/output.${destination}`);
      if (destination === "csv") expect(new TextDecoder().decode(output)).toBe(`label,value\nrow,${expected}\n`);
      else {
        const workbook = read(output);
        expect(utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]!]!, { header: 1 }))
          .toEqual([["label", "value"], ["row", expected]]);
      }
      expect(await readFuseFile(fs, "/input.csv")).toEqual(bytes);
    }
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await fs.destroy?.();
  }
});

it.each([{ inputBytes: 4 }, { cells: 1 }, { outputBytes: 4 }])("preserves the destination when UTF-7 exceeds %j", async limits => {
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  try {
    await writeFuseFile(fs, "/input.csv", new TextEncoder().encode('label,value\nrow,"+Z3FOrA-A+!Z"\n'));
    await writeFuseFile(fs, "/output.csv", new TextEncoder().encode("KEEP"));
    let stderr = "";
    const result = await createSsconvertCommand({ formats: [csvFormat], limits }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["-E", "UTF-7", "-I", "Gnumeric_stf:stf_csvtab", "/input.csv", "/output.csv"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode).toBe(1);
    expect(stderr).toContain("limit exceeded");
    expect(new TextDecoder().decode(await readFuseFile(fs, "/output.csv"))).toBe("KEEP");
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await fs.destroy?.();
  }
});
