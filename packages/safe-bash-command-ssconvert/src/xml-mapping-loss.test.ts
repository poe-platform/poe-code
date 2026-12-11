import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { createXlsxWriter, readXlsx } from "./codecs/xlsx.js";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";

for (const exportType of ["Gnumeric_Excel:xlsx", "Gnumeric_Excel:xlsx2"]) {
  for (const edits of [[], ["--set", "C10=42"], ["--recalc"]]) for (const destination of ["new", "existing", "input"] as const) {
    it(`rejects XML mapping loss in ${exportType} without changing the ${destination} destination (${edits.join(" ")})`, async () => {
      const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
      const input = new Uint8Array(await readFile(new URL("./fixtures/xlsx-ast/custom-xml-mappings.xlsx", import.meta.url)));
      await writeFuseFile(fs, "/input.xlsx", input);
      if (destination === "existing") await writeFuseFile(fs, "/saved.xlsx", new TextEncoder().encode("existing workbook"));
      const output = destination === "input" ? "input.xlsx" : "saved.xlsx";
      try {
        const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
          command: "ssconvert", cwd: "/", env: {}, fs: fs,
          ...createCommandArguments(["--export-type", exportType, ...edits, "input.xlsx", output]), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
          registerCleanup(cleanup) { cleanups.push(cleanup); }
        });
        expect(result.exitCode, errors.join("")).not.toBe(0);
        expect(errors.join("")).toContain("XML mappings");
        expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
        if (destination === "existing") expect(new TextDecoder().decode(await readFuseFile(fs, "/saved.xlsx"))).toBe("existing workbook");
        else if (destination === "new") await expect(readFuseFile(fs, "/saved.xlsx")).rejects.toThrow();
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup();
      }
    });
  }
}

it("saves an ordinary workbook and applies an unrelated cell edit", async () => {
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  const signal = new AbortController().signal;
  const context = { signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = await createXlsxWriter("2006")({ sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "Original" } }
  ] }] }, [], context);
  await writeFuseFile(fs, "/input.xlsx", input);
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--set", "C10=42", "input.xlsx", "saved.xlsx"]), signal,
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    expect(book.sheets[0]!.cells.map(cell => [cell.row, cell.column, cell.value])).toEqual([
      [0, 0, { kind: "string", value: "Original" }], [9, 2, { kind: "number", value: 42 }]
    ]);
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
