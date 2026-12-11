import { read, utils, write } from "@e965/xlsx";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("recalculates Windows CHAR text and dependent UNICODE values without changing XLSX inputs or formulas", async () => {
  // Matches the Excel-authored IronCalc TEXT/CHAR.xlsx caches, including _x000D_.
  const cases = [
    [129, "\u0081"], [141, "\u008d"], [143, "\u008f"], [144, "\u0090"], [157, "\u009d"],
    [128, "€"], [65, "A"], [13, "\r"]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([code]) => [code]));
  for (let row = 1; row <= cases.length; row++) {
    sheet[`B${row}`] = { t: "n", f: `CHAR(A${row})` };
    sheet[`C${row}`] = { t: "n", f: `UNICODE(B${row})` };
  }
  sheet["!ref"] = `A1:C${cases.length}`;
  const book = utils.book_new(); utils.book_append_sheet(book, sheet, "Data");
  const input = new Uint8Array(write(book, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  try {
    await writeFuseFile(fs, "/input.xlsx", input);
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "output.xlsx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors).toEqual([]);
    // The independent reader decodes OOXML text escapes before comparing values.
    const saved = read(await readFuseFile(fs, "/output.xlsx")).Sheets.Data!;
    for (const [index, [code, text]] of cases.entries()) {
      const row = index + 1;
      expect(saved[`A${row}`]).toMatchObject({ t: "n", v: code });
      expect(saved[`B${row}`]).toMatchObject({ t: "s", v: text, f: `CHAR(A${row})` });
      expect(saved[`C${row}`]).toMatchObject({ t: "n", v: text.codePointAt(0), f: `UNICODE(B${row})` });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
