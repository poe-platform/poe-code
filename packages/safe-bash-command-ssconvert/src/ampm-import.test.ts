import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { htmlFormat } from "@poe-code/spreadsheet-format-html";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

it.each(["csv", "html"])("converts %s AM/PM times to numeric XLSX cells with time formats", async extension => {
  const times = ["1:45 PM", "1:45:30 PM", "1 PM", "12:00 AM", "12:00 PM", "13:45", "13:45 PM", "'1:45 PM"];
  const input = extension === "csv" ? times.map((time, i) => `${i},${time}\n`).join("") :
    "<table>" + times.map((time, i) => `<tr><td>${i}</td><td>${time}</td></tr>`).join("") + "</table>";
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 1000, workbookWork: 1000000 }
  };
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, `/times.${extension}`, new TextEncoder().encode(input));
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [csvFormat, htmlFormat, xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments([`times.${extension}`, "times.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readXlsx(await readFuseFile(fs, "/times.xlsx"), context);
    const cells = book.sheets[0]!.cells.filter(cell => cell.column === 1);
    for (const [row, seconds] of [49500, 49530, 46800, 0, 43200].entries()) {
      expect(cells[row]!.value).toEqual({ kind: "number", value: expect.closeTo(seconds / 86400, 12) });
      expect(cells[row]!.format).toBe("h:mm:ss AM/PM");
    }
    if (extension === "csv") {
      expect(cells[5]!.value).toEqual({ kind: "number", value: expect.closeTo(49500 / 86400, 12) });
      expect(cells[5]!.format).toBe("h:mm");
    }
    expect(cells[6]!.value).toEqual({ kind: "string", value: "13:45 PM" });
    expect(cells[7]!.value).toEqual({ kind: "string", value: "1:45 PM" });
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
