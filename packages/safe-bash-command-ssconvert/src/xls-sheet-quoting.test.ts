import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { xlsFormat } from "@poe-code/spreadsheet-format-xls";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { createEngine, defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readGnumeric } from "./codecs/gnumeric.js";

it.each(["biff8", "biff7", "dsf"])("converts native %s apostrophe sheet references without changing the input", async profile => {
  const original = readFileSync(new URL(`../../spreadsheet-format-xls/src/fixtures/quoted-apostrophe/native-${profile}.xls`, import.meta.url));
  const fs = createMemoryFuseFileSystem(), errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  await writeFuseFile(fs, "/input.xls", original);
  await writeFuseFile(fs, "/output.csv", new TextEncoder().encode("sentinel\n"));
  try {
    const result = await createSsconvertCommand({ formats: [xlsFormat, csvFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["-I", "Gnumeric_Excel:excel", "-T", "Gnumeric_stf:stf_csv", "--recalc", "input.xls", "output.csv"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors.join("")).not.toContain("Unsupported ssconvert feature");
    expect(new TextDecoder().decode(await readFuseFile(fs, "/output.csv"))).toBe("10\n");
    expect(await readFuseFile(fs, "/input.xls")).toEqual(new Uint8Array(original));
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});

it.each(["biff7", "biff8", "dsf"])("preserves apostrophe references when exporting native XML to %s", async profile => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const bytes = readFileSync(new URL("../../spreadsheet-format-xls/src/fixtures/quoted-apostrophe/native.gnumeric", import.meta.url));
  const engine = createEngine({ formats: [xlsFormat], codecs: [
    { id: "native", description: "Gnumeric XML", extensions: [], read: readGnumeric }
  ] }), output: Uint8Array[] = [];
  try {
    const original = await engine.readWorkbook({ kind: "stream", source: [bytes] }, { importType: "native" }, context);
    await engine.writeWorkbook(original, { kind: "stream", sink: { async write(bytes) { output.push(bytes); } } },
      { exportType: `Gnumeric_Excel:excel_${profile}` }, context);
    const reopened = await engine.readWorkbook({ kind: "stream", source: output }, { importType: "Gnumeric_Excel:excel" }, context);
    expect(reopened.sheets.map(sheet => sheet.name)).toEqual(original.sheets.map(sheet => sheet.name));
    expect(reopened.sheets[0]!.cells[0]!.formula).toBe(original.sheets[0]!.cells[0]!.formula);
  } finally { await engine.dispose(); }
});
