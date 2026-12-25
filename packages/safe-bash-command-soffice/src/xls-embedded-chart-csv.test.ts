import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readCfb, readBiffRecords } from "@poe-code/spreadsheet-format-xls/biff-binary";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import * as XLSX from "@e965/xlsx";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core, sc/qa/unit/data/xls/embedded-chart.xls,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
const original = readFileSync(new URL("./fixtures/embedded-chart.xls", import.meta.url));
assert.equal(createHash("sha256").update(original).digest("hex"), "18f8f4292446f1be6f6aefeef4a805f63ee3bfd21e68b1e65cec8f99f85a16f3");
const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

function control(variant: string): Uint8Array {
  if (variant === "original") return new Uint8Array(original);
  const streams = new Map(readCfb(original, context)), workbook = Buffer.from(streams.get("Workbook")!);
  if (variant === "edited") {
    const offset = workbook.indexOf("here");
    assert.ok(offset >= 0);
    workbook.set(Buffer.from("HERE"), offset);
    streams.set("Workbook", workbook);
  } else {
    const records = readBiffRecords(workbook, context);
    const removed = records.filter(record => [0xeb, 0xec, 0x5d].includes(record.opcode) ||
      (record.offset >= 2631 && record.offset <= 3825));
    assert.equal(records.find(record => record.offset === 2631)?.opcode, 0x809);
    assert.equal(records.find(record => record.offset === 3825)?.opcode, 0xa);
    streams.set("Workbook", Buffer.concat(records.filter(record => !removed.includes(record)).map(record => {
      const bytes = Uint8Array.from(workbook.subarray(record.offset, record.offset + 4 + record.data.bytes.length));
      if (record.opcode === 0x85) {
        const view = new DataView(bytes.buffer), offset = view.getUint32(4, true);
        view.setUint32(4, offset - removed.filter(item => item.offset < offset)
          .reduce((size, item) => size + 4 + item.data.bytes.length, 0), true);
      }
      return bytes;
    })));
  }
  return writeCfb(streams, context);
}

for (const route of ["buffered", "command"]) for (const variant of ["original", "edited", "chart-removed"]) {
  for (const selector of ["default", "0", "2", "-1", "xlsx", "pdf"]) for (const existing of [false, true]) {
    test(`embedded chart export (${route}, ${variant}, ${selector}, existing=${existing})`, async () => {
      const input = control(variant), files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xls", input);
      await mkdirFusePath(fs, "/out");
      const csv = !["xlsx", "pdf"].includes(selector);
      const paths = !csv ? [`/out/input.${selector}`] : selector === "2" ? ["/out/input-Chart1.csv"] :
        selector === "-1" ? ["/out/input-Dummy.csv", "/out/input-Chart1.csv"] : ["/out/input.csv"];
      const saved = new TextEncoder().encode("existing output");
      if (existing) for (const path of paths) { files.set(path, saved); await writeFuseFile(fs, path, saved); }
      const format = !csv ? selector : selector === "default" ? "csv" :
        `csv:Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,${selector}`;
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xls"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      const rejected = selector === "pdf" && variant !== "chart-removed";
      assert.equal(result.exitCode, rejected ? 1 : 0, "stderr" in result ? result.stderr : stderr);
      if (rejected) assert.ok(("stderr" in result ? result.stderr : stderr).includes("Unsupported BIFF chart"));
      for (const path of paths) {
        if (rejected && !existing) {
          if (route === "buffered") assert.equal(files.has(path), false);
          else assert.deepEqual(await readFuseDirectory(fs, "/out"), []);
          continue;
        }
        const output = route === "buffered" ? files.get(path)! : await readFuseFile(fs, path);
        if (rejected) assert.deepEqual(output, saved);
        else if (csv) {
          const text = new TextDecoder().decode(output);
          const book = XLSX.read(text, { type: "string", raw: true });
          const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]!]!, { header: 1, defval: "" });
          if (path.includes("Chart1")) assert.deepEqual(rows, [["", "", ""], ["", "Label", "Value"],
            ["", "A", "2"], ["", "B", "3"], ["", "C", "4"]]);
          else {
            const sentence = `This sheet is ${variant === "edited" ? "HERE" : "here"} just to offset the sheet index.`;
            assert.deepEqual(rows, [[sentence]]);
            if (selector === "default") assert.equal(text, sentence + "\n");
          }
        } else if (selector === "xlsx") {
          // Compatibility export keeps the native-qualified sheet data while
          // omitting unsupported BIFF chart presentation. PDF still refuses it.
          const book = XLSX.read(output, { type: "array" });
          assert.deepEqual(book.SheetNames, ["Dummy", "Chart1"]);
          assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets.Dummy!, { header: 1, defval: "" }),
            [[`This sheet is ${variant === "edited" ? "HERE" : "here"} just to offset the sheet index.`]]);
          assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets.Chart1!, { header: 1, defval: "" }),
            [["Label", "Value"], ["A", 2], ["B", 3], ["C", 4]]);
          assert.equal([...readZipArchiveEntries(output).keys()].some(path => path.startsWith("xl/charts/")), false);
        } else assert.ok(output.length > saved.length);
      }
      assert.deepEqual(route === "buffered" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
    });
  }
}
