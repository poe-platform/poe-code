import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

const values = [314159, .0000314159];
const book = XLSX.utils.book_new(), sheet = XLSX.utils.aoa_to_sheet(values.map(value => [value]));
for (const address of ["A1", "A2"]) sheet[address]!.z = '0E+" "0';
XLSX.utils.book_append_sheet(book, sheet, "Signs");
const original = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));

for (const route of ["sync", "async", "command"] as const) for (const target of route === "sync" ? ["shown", "raw"] as const : ["shown", "raw", "pdf"] as const) {
  it(`keeps scientific signs before exponent spaces in ${target} (${route})`, async () => {
    const source = original.slice();
    const format = target === "pdf" ? "pdf" : `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,${target === "shown"},false`;
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
    const path = `/out/input.${target === "pdf" ? "pdf" : "csv"}`;
    let output: Uint8Array;
    if (route === "command") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", source);
      const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), original);
      output = await readFuseFile(fs, path);
    } else {
      const files = new Map([["/input.xlsx", source]]);
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      output = files.get(path)!;
    }
    assert.deepEqual(source, original);
    if (target === "pdf") assert.deepEqual(PdfDocument.load(output).getPage(0).extractText().trim().split("\n").map(line => line.trim()), ["3E+ 5", "3E- 5"]);
    else if (target === "shown") assert.equal(new TextDecoder().decode(output), "3E+ 5\n3E- 5\n");
    else assert.deepEqual(new TextDecoder().decode(output).trim().split("\n").map(Number), values);
  });
}
