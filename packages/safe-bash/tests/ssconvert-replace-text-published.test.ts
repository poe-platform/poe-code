import assert from "node:assert/strict";
import test from "node:test";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";
import { ssconvertCommands } from "../src/commands/ssconvert/index.js";

test("published ssconvert replaces exact XLSX names through the shell while preserving unknown parts", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const original = createStoredZipArchive({
    "[Content_Types].xml": encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    "xl/workbook.xml": encode(`<workbook xmlns="${ns}"><sheets/></workbook>`),
    "xl/worksheets/sheet1.xml": encode(`<worksheet xmlns="${ns}"><sheetData/><headerFooter><oddHeader>&amp;CMira Vale confidential</oddHeader><evenFooter>&amp;RMira Valley &amp;P</evenFooter></headerFooter></worksheet>`),
    "custom/keep.bin": Uint8Array.of(0, 255, 42)
  });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  try {
    await writeFuseFile(fs, "/in.xlsx", original);
    shell.use(ssconvertCommands());
    const result = await shell.exec('ssconvert --replace-text="Mira Vale" --replacement="Reviewer 7" /in.xlsx /out.xlsx');
    assert.equal(result.exitCode, 0, result.stderr);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/out.xlsx"));
    const sheet = new TextDecoder().decode(parts.get("xl/worksheets/sheet1.xml"));
    assert.ok(sheet.includes("&amp;CReviewer 7 confidential"));
    assert.ok(sheet.includes("&amp;RMira Valley &amp;P"));
    assert.deepEqual(parts.get("custom/keep.bin"), Uint8Array.of(0, 255, 42));
    assert.deepEqual(await readFuseFile(fs, "/in.xlsx"), original);
  } finally { await shell.dispose(); }
});
