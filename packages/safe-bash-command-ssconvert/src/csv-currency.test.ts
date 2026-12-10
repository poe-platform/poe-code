import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { csvFormat } from "./formats/csv.js";
import { htmlFormat } from "./formats/html.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { defaultSsconvertLimits } from "./engine.js";
import type { CapabilityContext } from "./contracts.js";

it.each(["xlsx", "html"])("preserves cents in mixed CSV columns exported to %s", async extension => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode('key,value\nsubtotal,"$1,234.50"\nfee,$.50\ncontrol,$5.00\ncustomer,ACME\n');
  await writeFuseFile(fs, "/prices.csv", input);
  const context: CapabilityContext = { signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [csvFormat, xlsxFormat, htmlFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["prices.csv", `prices.${extension}`]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readFuseFile(fs, `/prices.${extension}`);
    if (extension === "xlsx") {
      const book = await readXlsx(output, context);
      expect(book.sheets[0]!.cells.filter(cell => cell.column === 1)).toMatchObject([
        { value: { kind: "string", value: "value" } },
        { value: { kind: "number", value: 1234.5 }, format: "$#,##0.00_);[Red]($#,##0.00)" },
        { value: { kind: "number", value: 0.5 }, format: "$#,##0.00_);[Red]($#,##0.00)" },
        { value: { kind: "number", value: 5 }, format: "$#,##0_);[Red]($#,##0)" },
        { value: { kind: "string", value: "ACME" } }
      ]);
    } else {
      const html = new TextDecoder().decode(output);
      for (const value of ["$1,234.50", "$0.50", "$5"]) expect(html).toContain(`>${value} </td>`);
      expect(html).toContain(">ACME</td>");
    }
    expect(await readFuseFile(fs, "/prices.csv")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
