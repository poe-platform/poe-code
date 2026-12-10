import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { odsFormat } from "@poe-code/spreadsheet-format-ods";
import { createCommandArguments } from "safe-bash-contracts/command";
import { toByteSource } from "safe-bash-contracts/io";
import { createSsconvertCommand } from "../commands.js";

it.each(["openoffice", "odf"])("publishes %s ODF through the command stream", async edition => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode("Name,Value\na,1.25\n"));
  const core = fs, buffered = vi.fn(() => { throw new Error("buffered exporter"); });
  const nativeRead = fs.read;
  vi.spyOn(fs, "read").mockImplementation(async (...args) => {
    expect(args[3]).toBeLessThanOrEqual(65536);
    return nativeRead(...args);
  });
  const publish = vi.spyOn(core, "publish");
  const formats = [csvFormat, { ...odsFormat, services: odsFormat.services.map(codec => codec.direction === "write" ? { ...codec, write: buffered } : codec) }];
  const args = createCommandArguments(["-I", "Gnumeric_stf:stf_csvtab", "-T", `Gnumeric_OpenCalc:${edition}`, "/input.csv", "/output.ods"]);
  const cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  const signal = new AbortController().signal;
  try {
    const result = await createSsconvertCommand({ formats }).execute({ command: "ssconvert", args: args.args, argumentValues: args,
      cwd: "/", env: {}, fs: core, signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } }, registerCleanup(cleanup) { cleanups.push(cleanup); } });
    expect(result, errors.join("")).toMatchObject({ exitCode: 0 });
    expect(buffered).not.toHaveBeenCalled(); expect(publish).toHaveBeenCalledOnce();
    const engine = createEngine({ formats: [odsFormat] });
    try {
      const book = await engine.readWorkbook({ kind: "stream", filename: "output.ods", source: [await readFuseFile(fs, "/output.ods")] }, {}, { signal });
      expect(book.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 1)?.value).toMatchObject({ kind: "number", value: 1.25 });
    } finally { await engine.dispose(); }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.csv", "output.ods"]);
});
