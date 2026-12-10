import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, createOverlayFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, type CommandContext} from "safe-bash-contracts/command";
import {toByteSource} from "safe-bash-contracts/io";
import {createSsconvertCommand} from "./commands.js";
import {csvFormat, xlsxFormat} from "./index.js";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";

it.each(["absent", "lower", "upper"] as const)("publishes XLSX to an overlay with %s output", async existing => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const encode = (text: string) => new TextEncoder().encode(text);
  await writeFuseFile(lower, "/data.csv", encode("Name,Count\nApple,7\n"));
  if (existing !== "absent") await writeFuseFile(existing === "lower" ? lower : upper, "/data.xlsx", encode("original"));
  const fs = createOverlayFuseFileSystem({lower, upper});
  const args = createCommandArguments(["/data.csv", "/data.xlsx"]);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  const context: CommandContext = {command: "ssconvert", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {errors.push(new TextDecoder().decode(bytes));}}, registerCleanup(cleanup) {cleanups.push(cleanup);}};
  try {
    expect(await createSsconvertCommand({formats: [csvFormat, xlsxFormat]}).execute(context), errors.join("")).toMatchObject({exitCode: 0});
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/data.xlsx"));
    expect(parts.has("xl/workbook.xml")).toBe(true);
    expect(new TextDecoder().decode(parts.get("xl/worksheets/sheet1.xml"))).toContain("7");
    expect(await readFuseFile(upper, "/data.xlsx")).toEqual(await readFuseFile(fs, "/data.xlsx"));
    if (existing === "lower") expect(new TextDecoder().decode(await readFuseFile(lower, "/data.xlsx"))).toBe("original");
  } finally {for (const cleanup of cleanups.reverse()) await cleanup();}
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["data.csv", "data.xlsx"]);
});
