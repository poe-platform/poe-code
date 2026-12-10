import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createZipCodec } from "@poe-code/office-package";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { odsFormat } from "./formats/ods.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
  maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };

it.each([
  { id: 11, format: "0.00E+00", text: ["1.23E+03", "−2.25E+00"] },
  // Cell display includes fraction alignment spaces; denominator padding trails.
  { id: 12, format: "# ?/?", text: ["1234  1/2 ", "−2  1/4 "] },
  { id: 13, format: "# ??/??", text: ["1234   1/2  ", "−2   1/4  "] }
])("converts XLSX built-in format $id to ODS without changing the input", async ({ id, format, text }) => {
  const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="t" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet xmlns="${ss}"><cellXfs count="1"><xf numFmtId="${id}"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ss}"><sheetData><row r="1"><c r="A1" s="0"><v>1234.5</v></c><c r="B1" s="0"><v>-2.25</v></c></row></sheetData></worksheet>`
  };
  const zip = createZipCodec(), entries = [];
  for (const [name, value] of Object.entries(parts)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(value),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store" }, limits, context.signal));
  const input = await zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, context.signal);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs, ...createCommandArguments(["input.xlsx", "output.ods"]), signal: context.signal,
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } }, registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readOdf(await readFuseFile(fs, "/output.ods"), context), cells = book.sheets[0]!.cells;
    expect(cells.map(cell => cell.value)).toEqual([{ kind: "number", value: 1234.5 }, { kind: "number", value: -2.25 }]);
    expect(cells.map(cell => cell.format)).toEqual([format, format]);
    expect(await Promise.all(cells.map(cell => renderCellText(cell, book, context, "preserve")))).toEqual(text);
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
