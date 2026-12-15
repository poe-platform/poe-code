import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { ImportedValue } from "./workbook.js";
import { createSsconvertCommand } from "./commands.js";
import { createXlsxWriter } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { odsFormat } from "./formats/ods.js";

const node = (name: string, attributes: Record<string, string> = {}, children: ImportedValue[] = [], text = ""): ImportedValue =>
  ({ name, namespace: "http://schemas.openxmlformats.org/spreadsheetml/2006/main", attributes, children, text });

it.each([false, true])("converts XLSX conditions directly to ODS or rejects before publication (unsupported=%s)", async unsupported => {
  const signal = new AbortController().signal;
  const input = await createXlsxWriter("2006")({ sheets: [{ id: "s", name: "Input", cells: [{ row: 0, column: 0, value: { kind: "number", value: 5 } }],
    unsupportedRecords: [{ source: "xlsx", kind: "conditionalFormatting", disposition: "retained", data: node("conditionalFormatting", { sqref: "A1" }, [
      node("cfRule", { type: unsupported ? "iconSet" : "cellIs", operator: "greaterThan", priority: "1", dxfId: "0" }, [node("formula", {}, [], "3")])]) }] }],
    unsupportedRecords: [{ source: "xlsx", kind: "dxfs", disposition: "retained", data: node("dxfs", {}, [node("dxf", {}, [node("font", {}, [node("b"), node("color", { rgb: "FFCC0000" })])])]) }]
  }, [], { signal, own() {}, limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } });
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
      expect(errors.join("")).toContain("type 'iconSet'");
      expect(await readFuseFile(fs, "/output.ods")).toEqual(prior);
    } else {
      const entries = readZipArchiveEntries(await readFuseFile(fs, "/output.ods"));
      const document = parseXml(new TextDecoder().decode(entries.get("content.xml")));
      const styles = document.children.find(n => n.localName === "automatic-styles")!.children;
      const map = styles.flatMap(n => n.children).find(n => n.localName === "map");
      expect(map).toBeDefined();
      expect(map!.attributes).toContainEqual(expect.objectContaining({ name: "style:condition", value: "of:cell-content()>3" }));
      expect(map!.attributes).toContainEqual(expect.objectContaining({ name: "style:base-cell-address", value: "'Input'.A1" }));
      expect(errors.join("")).toBe("");
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); await fs.destroy(); }
});
