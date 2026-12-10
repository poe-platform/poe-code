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
const rows = [
  ["kind", "value"],
  ["iso space", "2024-02-29 13:45:00"],
  ["iso Z", "2024-02-29T13:45:00Z"],
  ["us ampm", "02/29/2024 1:45 PM"],
  ["control date", "2024-02-29"],
  ["control time", "13:45:00"]
];

it.each(["csv", "html"])("converts %s timestamps to numeric XLSX date-time cells", async extension => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(extension === "csv" ? rows.map(row => row.join(",")).join("\n") + "\n" :
    "<html><body><table>" + rows.map(row => "<tr>" + row.map(value => "<td>" + value + "</td>").join("") + "</tr>").join("") + "</table></body></html>");
  await writeFuseFile(fs, "/stamps." + extension, input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [csvFormat, htmlFormat, xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["stamps." + extension, "stamps.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await readFuseFile(fs, "/stamps.xlsx"), context);
    const cells = output.sheets[0]!.cells.filter(cell => cell.column === 1);
    expect(cells[0]!.value).toEqual({ kind: "string", value: "value" });
    for (const [index, format] of ["yyyy-mmm-dd h:mm:ss", 'yyyy-mm-dd"T"hh:mm:ss"Z"', "m/d/yyyy h:mm:ss AM/PM"].entries()) {
      expect(cells[index + 1]).toMatchObject({ value: { kind: "number", value: expect.closeTo(45351 + 13.75 / 24, 8) }, format });
    }
    expect(cells[4]).toMatchObject({ value: { kind: "number", value: 45351 }, format: "yyyy-mm-dd" });
    if (extension === "csv") expect(cells[5]).toMatchObject({ value: { kind: "number", value: expect.closeTo(13.75 / 24, 8) }, format: "h:mm:ss" });
    expect(await readFuseFile(fs, "/stamps." + extension)).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
