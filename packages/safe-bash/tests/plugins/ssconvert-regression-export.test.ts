import assert from "node:assert/strict";
import test from "node:test";
import { createZipCodec } from "@poe-code/office-package";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/lazy-optional.js";
import { xlsxFormat } from "../../src/commands/ssconvert/formats/xlsx.js";
import { odsFormat } from "../../src/commands/ssconvert/formats/ods.js";

test("published ssconvert exports portable regression formulas through the shell", async t => {
  const formulas = [
    "SUM(LINEST(B1:B5,A1:A5,TRUE,FALSE))", "SUM(TREND(B1:B5,A1:A5,3))",
    "SUM(GROWTH(E1:E5,D1:D5,5))", "STEYX(B1:B5,A1:A5)",
    "SUM(LOGEST(E1:E5,D1:D5))", "SLOPE(B1:B5,A1:A5)", "INTERCEPT(B1:B5,A1:A5)"
  ];
  const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const rows = formulas.map((formula, i) => `<row r="${i + 1}">` + (i < 5
    ? Object.entries({ A: i - 2, B: [11, 3, 16, 5, 15][i], D: i, E: 8 * 2 ** i })
      .map(([column, value]) => `<c r="${column}${i + 1}"><v>${value}</v></c>`).join("") : "") +
    `<c r="H${i + 1}"><f>${formula}</f></c></row>`).join("");
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ss}"><sheetData>${rows}</sheetData></worksheet>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const shell = new Shell({ fs }).use(ssconvertCommands({ formats: [xlsxFormat, odsFormat] }));
  t.after(() => shell.dispose());
  for (const command of ["ssconvert --recalc /input.xlsx /direct.xlsx", "ssconvert /direct.xlsx /output.ods"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const zip = createZipCodec();
  const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
  const archive = await zip.readZipArchive(await readFuseFile(fs, "/output.ods"), limits, t.signal);
  const entry = archive.entries.find(part => part.name === "content.xml")!;
  const chunks: Uint8Array[] = [];
  for await (const chunk of zip.decodeZipEntry(entry, limits, t.signal)) chunks.push(chunk);
  const xml = Buffer.concat(chunks).toString();
  for (const formula of [
    "SUM(LINEST([.B1:.B5];[.A1:.A5];TRUE();FALSE()))", "SUM(TREND([.B1:.B5];[.A1:.A5];3))",
    "SUM(GROWTH([.E1:.E5];[.D1:.D5];5))", "STEYX([.B1:.B5];[.A1:.A5])",
    "SUM(LOGEST([.E1:.E5];[.D1:.D5]))", "SLOPE([.B1:.B5];[.A1:.A5])", "INTERCEPT([.B1:.B5];[.A1:.A5])"
  ]) assert.ok(xml.includes(`table:formula="of:=${formula}"`), formula);
  assert.ok(!xml.includes("ORG.GNUMERIC.EXCEL."));
});
