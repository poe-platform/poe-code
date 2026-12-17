import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx, createXlsxWriter } from "./codecs/xlsx.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";

for (const fixture of ["embedded-files", "xml-mapped-order"]) for (const edits of [[], ["--recalc"], ["--set", "D10=42"]])
it.each(["new", "existing", "input"])(`rejects ${fixture} without changing source or destination (edits=${edits.join(" ")}, %s)`, async destination => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/xlsx-ast/${fixture}.xlsx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  const output = destination === "input" ? "/input.xlsx" : "/output.xlsx";
  await writeFuseFile(fs, "/input.xlsx", input);
  const previous = new TextEncoder().encode("existing workbook contents");
  if (destination === "existing") await writeFuseFile(fs, output, previous);
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments([...edits, "/input.xlsx", output]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(1);
    expect(errors.join("")).toContain(fixture === "embedded-files" ? "embedded objects" : "XML mappings");
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
    if (destination === "existing") expect(await readFuseFile(fs, output)).toEqual(previous);
    if (destination === "new") await expect(readFuseFile(fs, output)).rejects.toBeDefined();
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});

it("still converts an ordinary workbook with recalculation", async () => {
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
  const signal = new AbortController().signal;
  const context = { signal, own() {}, limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = await createXlsxWriter("2008")({ sheets: [{ id: "data", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 42 } }
  ] }] }, [], context);
  await writeFuseFile(fs, "/input.xlsx", input);
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs, signal,
      ...createCommandArguments(["--recalc", "/input.xlsx", "/output.xlsx"]),
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode).toBe(0);
    expect((await readXlsx(await readFuseFile(fs, "/output.xlsx"), context)).sheets[0]!.cells[0]!.value)
      .toEqual({ kind: "number", value: 42 });
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});

for (const [fixture, expected] of [
  ["embedded-files", '"This is a simple excel document, with two embeded files in it"\n"One of those is another excel document"\n"The second is a zip file"\n'],
  ["xml-mapped-order", "INV-204\n"],
  ["power-pivot-model", "\n"]
] as const) it(`extracts worksheet cells from ${fixture} to CSV`, async () => {
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  const input = new Uint8Array(await readFile(new URL(`./fixtures/xlsx-ast/${fixture}.xlsx`, import.meta.url)));
  await writeFuseFile(fs, "/input.xlsx", input);
  await writeFuseFile(fs, "/output.csv", new TextEncoder().encode("previous output"));
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, csvFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["/input.xlsx", "/output.csv"]), stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/output.csv"))).toBe(expected);
    expect(errors.join("")).toContain("conversion would lose");
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
