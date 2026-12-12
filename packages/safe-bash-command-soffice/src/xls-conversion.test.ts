import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice sc/qa/unit/data/xls/opencl/financial/SLN.xls at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
const workbook = readFileSync(new URL("./fixtures/SLN.xls", import.meta.url));
const decoder = new TextDecoder();

for (const route of ["map", "command"]) {
  test(`BIFF XLS exports native cell values and dimensions (${route})`, async () => {
    const files = new Map<string, Uint8Array>([["/input.xls", workbook]]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", workbook);
    const args = ["--headless", "--convert-to", "csv", "--outdir", "/out", "/input.xls"];
    let stderr = "";
    const result = route === "map" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const csv = decoder.decode(route === "map" ? files.get("/out/input.csv")! : await readFuseFile(fs, "/out/input.csv"));
    const rows = csv.trimEnd().split("\n");
    assert.equal(rows.length, 11);
    assert.equal(rows[0], "50000,3500,84,553.571428571429");
    assert.ok(rows.every(row => row.split(",").length === 4));
    assert.equal(rows[7], "50007,,91,549.527472527473");
    assert.equal(rows[10], ",3510,94,-37.3404255319149");
    assert.ok(!csv.includes("\0") && !csv.includes("\ufffd"));
  });
}

for (const format of ["xlsx", "html", "pdf", "docx", "txt", "cat"]) {
  test(`XLS ${format} uses spreadsheet cells instead of binary text`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", workbook);
    let stdout = "", stderr = "";
    const args = format === "cat" ? ["--cat", "/input.xls"] : ["--convert-to", format, "--outdir", "/out", "/input.xls"];
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
      stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    if (format === "cat" || format === "txt") {
      const text = format === "cat" ? stdout : decoder.decode(await readFuseFile(fs, "/out/input.txt"));
      assert.ok(text.startsWith("50000\t3500\t84\t553.57142857142856"), text);
      assert.equal(text.trimEnd().split("\n").length, 11);
    } else if (format === "html") {
      const html = decoder.decode(await readFuseFile(fs, "/out/input.html"));
      assert.ok(html.includes("50000") && html.includes("$553.57"));
      assert.ok(!html.includes("\0") && !html.includes("\ufffd"));
    } else {
      const output = await readFuseFile(fs, `/out/input.${format}`);
      if (format === "pdf") assert.ok(decoder.decode(output.subarray(0, 5)).startsWith("%PDF-"));
      else {
        const entries = readZipArchiveEntries(output);
        if (format === "xlsx") {
          assert.ok(decoder.decode(entries.get("xl/workbook.xml")).includes('name="Sheet1"'));
          const sheet = decoder.decode(entries.get("xl/worksheets/sheet1.xml"));
          const cell = parseXml(sheet).children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children)
            .find(node => node.attributes.some(attribute => attribute.localName === "r" && attribute.value === "D1"))!;
          assert.equal(cell.children.find(node => node.localName === "f")?.text, "SLN(A1,B1,C1)");
          assert.equal(cell.children.find(node => node.localName === "v")?.text, "553.57142857142856");
          assert.ok(sheet.includes('<c r="A1" s="1"><v>50000</v></c>'));
        } else assert.ok(decoder.decode(entries.get("word/document.xml")).includes("50000"));
      }
    }
  });
}

for (const bytes of [workbook.subarray(0, 512), new TextEncoder().encode("not a workbook")]) {
  for (const format of ["csv", "xlsx", "html", "pdf", "docx", "txt", "cat"]) {
    test(`unsupported XLS fails without output or replacement (${format}, ${bytes.length})`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xls", bytes);
      const saved = new TextEncoder().encode("existing output");
      await mkdirFusePath(fs, "/out");
      await writeFuseFile(fs, `/out/input.${format}`, saved);
      let stdout = "", stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(format === "cat" ? ["--cat", "/input.xls"] : ["--convert-to", format, "--outdir", "/out", "/input.xls"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(chunk) { stdout += decoder.decode(chunk); } },
        stderr: { async write(chunk) { stderr += decoder.decode(chunk); } }
      });
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, "");
      assert.ok(stderr.includes("Error:"), stderr);
      assert.deepEqual(await readFuseFile(fs, `/out/input.${format}`), saved);
      assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)), [`input.${format}`]);
    });
  }
}

for (const sheet of ["-1", "1"]) test(`XLS CSV sheet selection ${sheet}`, async () => {
  const files = new Map<string, Uint8Array>([["/input.xls", workbook]]);
  const result = await runSofficeCli(["--convert-to", `csv:Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,${sheet}`, "/input.xls"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(files.has("/input-Sheet1.csv"));
  assert.ok(!files.has("/input.csv"));
  assert.equal(decoder.decode(files.get("/input-Sheet1.csv")).trimEnd().split("\n").length, 11);
});

test("XLS CSV exports formulas when requested", async () => {
  const files = new Map<string, Uint8Array>([["/input.xls", workbook]]);
  const result = await runSofficeCli(["--convert-to", "csv:Text - txt - csv (StarCalc):59,34,76,1,,,,,false,true", "/input.xls"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(decoder.decode(files.get("/input.csv")).startsWith("50000;3500;84;=SLN(A1,B1,C1)\n"));
});

test("synchronous XLS conversion fails clearly instead of publishing binary text", () => {
  const files = new Map<string, Uint8Array>([["/input.xls", workbook]]);
  const result = runSofficeCliSync(["--convert-to", "csv", "/input.xls"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous runSofficeCli"));
  assert.equal(files.size, 1);
});


test("XLS retains multiple sheets and typed cells in XLSX", async () => {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([[42, true, "42"]]);
  XLSX.utils.book_append_sheet(book, sheet, "Data");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["second sheet"]]), "More");
  const files = new Map<string, Uint8Array>([["/input.xls", new Uint8Array(XLSX.write(book, { type: "array", bookType: "biff8" }))]]);
  const result = await runSofficeCli(["--convert-to", "xlsx", "/input.xls"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const restored = XLSX.read(files.get("/input.xlsx"), { type: "array" });
  assert.deepEqual(restored.SheetNames, ["Data", "More"]);
  assert.equal(restored.Sheets.Data!.A1.v, 42);
  assert.equal(restored.Sheets.Data!.B1.v, true);
  assert.equal(restored.Sheets.Data!.C1.v, "42");
  assert.equal(restored.Sheets.More!.A1.v, "second sheet");
  const selected = await runSofficeCli(["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,2", "/input.xls"], files);
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.equal(decoder.decode(files.get("/input-More.csv")), '"second sheet"\n');
});
