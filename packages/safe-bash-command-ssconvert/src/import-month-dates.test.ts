import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { htmlFormat } from "@poe-code/spreadsheet-format-html";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const dates = [
  ["5 March 2024", 45356, "d-mmm-yyyy", "2024/03/05"],
  ["2024-03", 45352, "yyyy/m", "2024/03/01"],
  ["12/2024", 45627, "m/yyyy", "2024/12/01"],
  ["March 5 2024", 45356, "mmm/dd/yyyy", "2024/03/05"],
  ["5-Mar-2024", 45356, "d-mmm-yyyy", "2024/03/05"]
] as const;

it.each(["csv", "html"])("imports named and month-only %s dates and round-trips through XLSX", async extension => {
  const fs = createMemoryFuseFileSystem();
  const rows = dates.map(([text], row) => [String.fromCharCode(97 + row), text]);
  const input = new TextEncoder().encode(extension === "csv" ? rows.map(row => row.join(",")).join("\n") + "\n" :
    "<table>" + rows.map(row => "<tr>" + row.map(text => "<td>" + text + "</td>").join("") + "</tr>").join("") + "</table>");
  await writeFuseFile(fs, "/dates." + extension, input);
  const command = createSsconvertCommand({ formats: [csvFormat, htmlFormat, xlsxFormat] });
  const cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  try {
    for (const args of [["dates." + extension, "dates.xlsx"], ["dates.xlsx", "back.csv"]]) {
      const result = await command.execute({ command: "ssconvert", cwd: "/", env: {}, fs: fs,
        ...createCommandArguments(args), signal: context.signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
    }
    const output = await readXlsx(await readFuseFile(fs, "/dates.xlsx"), context);
    expect(output.sheets[0]!.cells.filter(cell => cell.column === 1)).toMatchObject(
      dates.map(([, value, format]) => ({ value: { kind: "number", value }, format })));
    expect(new TextDecoder().decode(await readFuseFile(fs, "/back.csv"))).toBe(
      dates.map(([, , , value], row) => String.fromCharCode(97 + row) + "," + value + "\n").join(""));
    expect(await readFuseFile(fs, "/dates." + extension)).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
