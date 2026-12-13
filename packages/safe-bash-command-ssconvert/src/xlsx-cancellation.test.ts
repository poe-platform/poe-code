import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry, createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter } from "@poe-code/xlsx-ast/xlsx";
import { ssconvertCommands } from "./command.js";
import { ssconvertCommands as selectedCommands } from "./commands.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";

vi.hoisted(() => vi.resetModules());

// Exercise the changed leaf sources together through the real command bindings.
vi.mock("@poe-code/spreadsheet-format-xlsx", () => import(new URL("../../spreadsheet-format-xlsx/src/index.ts", import.meta.url).href));
vi.mock("../../spreadsheet-format-xlsx/src/xlsx.js", () => import(new URL("../../xlsx-ast/src/xlsx.ts", import.meta.url).href));
vi.mock("@poe-code/spreadsheet-format-csv", () => import(new URL("../../spreadsheet-format-csv/src/index.ts", import.meta.url).href));

it.each(["default", "selected"])("cancels active XLSX export through the %s plugin without publishing and remains usable", async mode => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("XLSX deadline");
  const marker = "CSV-TIMER-ROW-";
  const input = await createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Data", cells: Array.from({ length: 512 }, (_, row) => ({
    row, column: 0, value: { kind: "string", value: marker.repeat(16) }
  })) }] }, [], { signal: new AbortController().signal, limits: defaultSsconvertLimits, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" } });
  await writeFuseFile(fs, "/input.xlsx", input);
  await writeFuseFile(fs, "/output.csv", new TextEncoder().encode("KEEP-ORIGINAL\n"));
  await writeFuseFile(fs, "/small.csv", new TextEncoder().encode("Name,Amount\nOffice,12\n"));
  const commands = new CommandRegistry();
  (mode === "default" ? ssconvertCommands() : selectedCommands({ formats: [xlsxFormat, csvFormat] }))
    .setup({ commands, use() {}, registerFileSystem() {} });
  const command = commands.get("ssconvert")!;
  const cleanups: (() => void | Promise<void>)[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined, stagedBytes = 0, stderr = "";
  const write = fs.write!.bind(fs);
  const spy = vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    const count = await write(...args);
    // This prefix begins encoded CSV, never a ZIP or serialized XLSX record.
    // Start the deadline only after real output has reached anonymous staging.
    if (timer === undefined && new TextDecoder().decode(args[3].subarray(0, marker.length)) === marker) {
      stagedBytes += count;
      timer = setTimeout(() => controller.abort(reason), 0);
    }
    return count;
  });
  const run = (input: string, output: string, signal: AbortSignal) => {
    const argumentValues = createCommandArguments([input, output]);
    return command.execute({ command: "ssconvert", args: argumentValues.args, argumentValues,
      cwd: "/", env: {}, fs, signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, registerCleanup(close) { cleanups.push(close); } });
  };
  try {
    await expect(run("/input.xlsx", "/output.csv", controller.signal)).rejects.toBe(reason);
    expect(stagedBytes).toBeGreaterThan(0);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/output.csv"))).toBe("KEEP-ORIGINAL\n");
    spy.mockRestore();
    expect(await run("/small.csv", "/followup.csv", new AbortController().signal)).toMatchObject({ exitCode: 0 });
    expect(new TextDecoder().decode(await readFuseFile(fs, "/followup.csv"))).toBe("Name,Amount\nOffice,12\n");
    expect(stderr).toBe("");
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort())
      .toEqual(["followup.csv", "input.xlsx", "output.csv", "small.csv"]);
  } finally {
    clearTimeout(timer); spy.mockRestore();
    for (const close of cleanups.reverse()) await close();
    await fs.destroy?.();
  }
});
