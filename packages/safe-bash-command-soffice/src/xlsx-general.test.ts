import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const numbers = [
  ["1e-07", "0.0000001"], ["1.2345e-05", "0.000012345"],
  ["0.3333333333333333", "0.333333333333333"],
  ["123456789.1234568", "123456789.123457"],
  ["1e+16", "1E+016"], ["-1e+16", "-1E+016"],
  ["5.0", "5"], ["-0", "0"], ["-0.0", "0"],
  ["-1e-07", "-0.0000001"], ["1e15", "1000000000000000"],
  ["9007199254740991", "9007199254740991"], ["1e-14", "0.00000000000001"],
  ["1e-15", "1E-015"], ["1.234567890123456e20", "1.23456789012346E+020"]
];
const bytes = createStoredZipArchive({
  "xl/worksheets/sheet1.xml": new TextEncoder().encode(`<worksheet><sheetData>${numbers.map(([raw]) =>
    `<row><c><v>${raw}</v></c><c t="n"><v>${raw}</v></c><c><f>10*0.5</f><v>5.0</v></c><c t="str"><v>${raw}</v></c><c t="inlineStr"><is><t>${raw}</t></is></c></row>`
  ).join("")}</sheetData></worksheet>`)
});

for (const route of ["sync", "async", "file"]) {
  it(`exports XLSX General numbers and cached results without changing strings (${route})`, async () => {
    const args = ["--headless", "--convert-to", "csv", "/numbers.xlsx"];
    let output: Uint8Array;
    if (route === "file") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/numbers.xlsx", bytes);
      const result = await runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/numbers.csv");
    } else {
      const files = new Map([["/numbers.xlsx", bytes]]);
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/numbers.csv")!;
    }
    assert.equal(new TextDecoder().decode(output), numbers.map(([raw, expected]) => `${expected},${expected},5,${raw},${raw}\n`).join(""));
  });
}
