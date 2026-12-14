import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry, createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { ssconvertCommands } from "./command.js";
import { ssconvertCommands as selectedCommands } from "./commands.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";

vi.hoisted(() => vi.resetModules());
vi.mock("@poe-code/spreadsheet-format-csv", () => import(new URL("../../spreadsheet-format-csv/src/index.ts", import.meta.url).href));

// Few cells, each below Excel's field limit: a row-count checkpoint misses this.
const fields = Array.from({ length: 4 }, (_, row) => ` row ${row}, "quoted" é 😀\r\nCR\rLF\n ` + "text ".repeat(4000));
const input = fields.map(field => '"' + field.replaceAll('"', '""') + '"\r\n').join("");
const encodings = ["utf8", "utf8-bom", "utf16le", "utf16be"] as const;
const cases = ["default", "retained"].flatMap(mode => ["csv", "xlsx"].flatMap(destination =>
  encodings.map(encoding => ({ mode, destination, encoding }))));

it.each(cases)("cancels long $encoding CSV to $destination through $mode commands and recovers", async ({ mode, destination, encoding }) => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("CSV import deadline");
  const bytes = encoding === "utf8" ? Buffer.from(input) : encoding === "utf8-bom" ? Buffer.from("\ufeff" + input) :
    Buffer.from("\ufeff" + input, "utf16le");
  if (encoding === "utf16be") bytes.swap16();
  await writeFuseFile(fs, "/input.csv", bytes);
  await writeFuseFile(fs, `/output.${destination}`, new TextEncoder().encode("KEEP-ORIGINAL\n"));
  await writeFuseFile(fs, "/small.csv", new TextEncoder().encode("Name,Amount\nOffice,12\n"));
  const retained = { ...csvFormat, services: csvFormat.services.map(service => {
    const { readWorkbookSource, ...rest } = service;
    void readWorkbookSource; return rest;
  }) };
  const commands = new CommandRegistry();
  (mode === "default" ? ssconvertCommands() : selectedCommands({ formats: [retained, xlsxFormat] }))
    .setup({ commands, use() {}, registerFileSystem() {} });
  const command = commands.get("ssconvert")!, cleanups: (() => void | Promise<void>)[] = [];
  let stderr = "", heartbeat = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const run = (input: string, output: string, signal = new AbortController().signal) => {
    const argumentValues = createCommandArguments([input, output]);
    return command.execute({ command: "ssconvert", args: argumentValues.args, argumentValues,
      cwd: "/", env: {}, fs, signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, registerCleanup(close) { cleanups.push(close); } });
  };
  const reader = createEngine({ formats: [csvFormat, xlsxFormat] });
  try {
    // Resolve lazy format imports before scheduling: only conversion work can
    // allow these timers to run. Neither the clock nor default cache is changed.
    expect(await run("/small.csv", `/warmup.${destination}`)).toMatchObject({ exitCode: 0 });
    timer = setTimeout(() => {
      heartbeat++;
      timer = setTimeout(() => { heartbeat++; controller.abort(reason); }, 0);
    }, 0);
    await expect(run("/input.csv", `/output.${destination}`, controller.signal)).rejects.toBe(reason);
    expect(heartbeat).toBe(2);
    expect(new TextDecoder().decode(await readFuseFile(fs, `/output.${destination}`))).toBe("KEEP-ORIGINAL\n");
    expect(await run("/input.csv", `/followup.${destination}`)).toMatchObject({ exitCode: 0 });
    const book = await reader.readWorkbook({ kind: "stream", source: [await readFuseFile(fs, `/followup.${destination}`)],
      filename: `followup.${destination}` }, {}, { signal: new AbortController().signal });
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(fields.map(value => ({ kind: "string", value })));
    expect(stderr).toBe("");
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort())
      .toEqual([`followup.${destination}`, "input.csv", `output.${destination}`, "small.csv", `warmup.${destination}`]);
  } finally {
    clearTimeout(timer);
    await reader.dispose();
    for (const close of cleanups.reverse()) await close();
    await fs.destroy?.();
  }
});
