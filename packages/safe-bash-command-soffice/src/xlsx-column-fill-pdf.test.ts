import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import {runSofficeCli, runSofficeFileCli} from "./index.js";

it("prints inherited XLSX column fills identically through both async APIs", async () => {
  const bytes = await readFile(new URL("../../safe-bash-command-ssconvert/src/fixtures/xlsx-column-style/column_style.xlsx", import.meta.url));
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
  const files = new Map([["/input.xlsx", bytes]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/out/input.pdf")!;
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.xlsx", bytes);
  let stderr = "";
  const streamed = await runSofficeFileCli(args, {filesystem:filesystem, stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(streamed.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(filesystem, "/out/input.pdf"), output);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  assert.ok(pdf.extractText().includes("Sheet1"));
  assert.ok(pdf.extractText().includes("Page 1"));
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.ok(display.paths.length > 0, "the empty cell has a painted background");
});
