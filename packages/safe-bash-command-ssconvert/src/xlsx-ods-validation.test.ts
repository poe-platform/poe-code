import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createSsconvertCommand } from "./commands.js";
import { createXlsxWriter } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { odsFormat } from "./formats/ods.js";

const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

it.each([false, true])("converts XLSX validation directly to ODS or rejects without publication (unsupported=%s)", async unsupported => {
  const signal = new AbortController().signal;
  const input = await createXlsxWriter("2006")({ sheets: [{ id: "s", name: "Input", cells: [{
    row: 0, column: 0, value: { kind: "number", value: 5 }
  }], unsupportedRecords: [{ source: "xl/worksheets/sheet1.xml", kind: "dataValidations", disposition: "retained", data: {
    name: "dataValidations", namespace, attributes: { count: "1" }, children: [{
      name: "dataValidation", namespace, attributes: { type: unsupported ? "custom" : "whole", operator: "greaterThan", sqref: "A1", allowBlank: "1", showErrorMessage: "1" },
      children: [{ name: "formula1", namespace, text: "1" }]
    }]
  } }] }] }, [], { signal, own() {}, limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } });
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  const prior = new TextEncoder().encode("existing workbook");
  await writeFuseFile(fs, "/input.xlsx", input); await writeFuseFile(fs, "/output.ods", prior);
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs, signal,
      ...createCommandArguments(["--recalc", "input.xlsx", "output.ods"]), stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(unsupported ? 1 : 0);
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
    if (unsupported) {
      expect(errors.join("")).toContain("type 'custom'");
      expect(await readFuseFile(fs, "/output.ods")).toEqual(prior);
    } else {
      const xml = new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output.ods")).get("content.xml"));
      expect(xml).toContain('table:condition="of:cell-content-is-whole-number() and cell-content()&gt;1"');
      expect(xml).toContain("table:content-validation-name=");
      expect(errors.join("")).toBe("");
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); await fs.destroy(); }
});
