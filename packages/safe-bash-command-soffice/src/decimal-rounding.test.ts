import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import controls from "./fixtures/decimal-rounding.json" with { type: "json" };

// Apache POI (Apache-2.0) decimal-format.xlsx at 52401ba0d834014c098a60873f24022ee401df3f,
// test-data/spreadsheet; SHA256 077dc9ab231d3c1d29c2a3db305d3b499643d7cdf4c58cf8ecd75bcfe1dd2da7.
// CSV controls captured with LibreOffice 24.2.7.2, save-as-shown=true.
const original = new Uint8Array(readFileSync(new URL("./fixtures/decimal-format.xlsx", import.meta.url)));
for (const route of ["sync", "async", "command"] as const) for (const target of route === "sync" ? ["shown", "raw"] as const : ["shown", "raw", "pdf"] as const) {
  it(`rounds the original XLSX for ${target} (${route})`, async () => {
    const format = target === "pdf" ? "pdf" : `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,${target === "shown"},false`;
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
    let output: Uint8Array;
    const path = `/out/input.${target === "pdf" ? "pdf" : "csv"}`;
    if (route === "command") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", original);
      const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, path);
    } else {
      const files = new Map([["/input.xlsx", original]]);
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get(path)!;
    }
    if (target === "pdf") assert.deepEqual(PdfDocument.load(output).getPage(0).extractText().trim().split("\n").map(line => line.trim()), ["1.01", "1.00"]);
    else assert.equal(new TextDecoder().decode(output), target === "shown" ? "1.01 \n1.00 \n" : "1.005\n1.004\n");
  });
}

it("matches native Calc at signed decimal halfway boundaries and scientific carries", async () => {
  const book = XLSX.utils.book_new(), sheet = XLSX.utils.aoa_to_sheet(controls.map(({ value }) => [value]));
  controls.forEach(({ format }, index) => { sheet[`A${index + 1}`]!.z = format; });
  XLSX.utils.book_append_sheet(book, sheet, "Rounding");
  const files = new Map([["/input.xlsx", new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }))]]);
  const result = await runSofficeCli(["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(new TextDecoder().decode(files.get("/input.csv")!).trimEnd().split("\n"), controls.map(({ expected }) => expected));
});
