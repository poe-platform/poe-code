import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { csvFormat } from "./formats/csv.js";
import { odsFormat } from "./formats/ods.js";
import { xlsxFormat } from "./formats/xlsx.js";

// LibreOffice Calc fixture with red negatives in styles.xml and parentheses
// in content.xml. Both styles map nonnegative values to a separate pattern.
// Unused trailing columns were removed to avoid expanding 32,762 blank cells.
it.each(["xlsx", "txt"])("preserves LibreOffice ODS negative sections in %s output", async extension => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const input = await readFile(new URL("./fixtures/negative-formats.ods", import.meta.url));
  await writeFuseFile(fs, "/in.ods", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  const context: CapabilityContext = { signal, own(cleanup) { cleanups.push(cleanup); },
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  try {
    const result = await createSsconvertCommand({ formats: [odsFormat, xlsxFormat, csvFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs, signal,
      ...createCommandArguments([
        ...(extension === "txt" ? ["-T", "Gnumeric_stf:stf_assistant", "-O", "format=preserve"] : []),
        "in.ods", `out.${extension}`
      ]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readFuseFile(fs, `/out.${extension}`);
    if (extension === "txt") {
      expect(new TextDecoder().decode(output)).toBe('"red negatives",1234.50,-2.25\nparentheses,"1,234.50 ",(2.25)\n');
    } else {
      const book = await readXlsx(output, context);
      const cells = book.sheets[0]!.cells.filter(cell => cell.column === 1 || cell.column === 2);
      expect(cells.map(cell => cell.value)).toEqual([1234.5, -2.25, 1234.5, -2.25].map(value => ({ kind: "number", value })));
      expect(cells.map(cell => cell.format)).toEqual([
        '[>=0]0.00;[Red]"-"0.00', '[>=0]0.00;[Red]"-"0.00',
        '[>=0]#,##0.00" ";"("#,##0.00")"', '[>=0]#,##0.00" ";"("#,##0.00")"'
      ]);
      expect(await Promise.all(cells.map(cell => renderCellText(cell, book, context, "preserve"))))
        .toEqual(["1234.50", "-2.25", "1,234.50 ", "(2.25)"]);
    }
    expect(input.equals(await readFuseFile(fs, "/in.ods"))).toBe(true);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
