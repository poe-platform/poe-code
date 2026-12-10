import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";

// An openpyxl workbook with two columns and one data row.
const workbook = readFileSync(new URL("./fixtures/book.xlsx", import.meta.url));
const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

test("file identifies an Excel workbook by content for paths and stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/book.xlsx", workbook);
  await writeFuseFile(fs, "/upload", workbook);
  for (const name of ["book.xlsx", "upload", "-"]) {
    for (const [options, expected] of [
      [[], `${name === "-" ? "/dev/stdin" : name}: Microsoft Excel 2007+`],
      [["-b", "--mime-type"], mime],
      [["-bi"], `${mime}; charset=binary`],
    ] as const) {
      const result = await run([...options, name], {}, { fs: fs, stdin: toByteSource(workbook) });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${expected}\n`);
    }
  }
});

test("file keeps ZIP classification when the sniff cap precedes Office entries", async () => {
  const result = await run(["-b", "--mime-type", "-"], { limits: { maxSniffBytes: 30 } }, {
    stdin: toByteSource(workbook),
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "application/zip\n");
});
