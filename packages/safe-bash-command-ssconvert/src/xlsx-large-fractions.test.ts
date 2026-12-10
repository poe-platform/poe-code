import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createSsconvertCommand } from "./commands.js";
import { createXlsxWriter } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { htmlFormat } from "./formats/html.js";
import { csvFormat } from "./formats/csv.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

it.each(["html", "preserved text"])("exports large fraction-formatted XLSX cells to %s", async output => {
  const input = await createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Fractions", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "big" } },
    ...[1e16, 0.5, 1e20, 9007199254740992, -1e16].map((value, index) => ({
      row: 0, column: index + 1, format: "# ?/?", value: { kind: "number" as const, value }
    }))
  ] }] }, [], context);
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  const args = output === "html" ? ["input.xlsx", "output.html"]
    : ["-T", "Gnumeric_stf:stf_assistant", "-O", "format=preserve", "input.xlsx", "output.csv"];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, htmlFormat, csvFormat] }).execute({
      command: "ssconvert", cwd: "/", env: { LC_ALL: "C" }, fs: fs, ...createCommandArguments(args),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors).toEqual([]);
    const text = new TextDecoder().decode(await readFuseFile(fs, "/" + args.at(-1)!));
    const cells = ["big", "10000000000000000   ", "1/2 ", "100000000000000000000   ", "9007199254740992   ", "&#8722;10000000000000000   "];
    if (output === "html") for (const cell of cells) expect(text).toContain(">" + cell + "</td>");
    else expect(text).toBe('big,"10000000000000000   ","1/2 ","100000000000000000000   ","9007199254740992   ","−10000000000000000   "\n');
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
