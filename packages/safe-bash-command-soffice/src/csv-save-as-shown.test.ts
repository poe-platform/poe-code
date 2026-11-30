import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeFileCli } from "./index.js";

for (const extension of ["ods", "xlsx"] as const) for (const route of ["bytes", "file"]) {
  for (const selector of [-1, 2, 0, undefined]) for (const shown of [false, true]) {
    it(`${extension} ${route} selector=${selector} save-as-shown=${shown}`, async () => {
      const book = XLSX.utils.book_new();
      const values: [number | string, string][] = [[2, "0.00"], [12345, "#,##0.00"],
        [25.378, "0.00"], [0.401, "0.00%"], [45306, "dd/mm/yyyy"],
        [(5 * 3600 + 35 * 60 + 31.2) / 86400, "hh:mm"],
        [0.23400499999999999, "h:mm:ss"], [0.65400539999999996, "h:mm:ss"], ["café", "General"]];
      for (const name of ["First", "Second"]) {
        const sheet = XLSX.utils.aoa_to_sheet(values.map(([value]) => [value]));
        values.forEach(([, format], index) => { sheet[`A${index + 1}`]!.z = format; });
        XLSX.utils.book_append_sheet(book, sheet, name);
      }
      const input = `/book.${extension}`, bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: extension }));
      const files = new Map([[input, bytes]]), filesystem = new MemoryFileSystem();
      await filesystem.writeFile(input, bytes);
      const args = ["--convert-to", selector === undefined && !shown ? "csv" : `csv:Text - txt - csv (StarCalc):44,34,65535,1,,0,true,true,${shown},false,false,${selector ?? 0}`, "--outdir", "/out", input];
      const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args,
        { filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
      const names = selector === -1 ? ["book-First.csv", "book-Second.csv"] : selector === 2 ? ["book-Second.csv"] : ["book.csv"];
      assert.deepEqual(route === "bytes" ? [...files.keys()].filter(path => path.startsWith("/out/")).map(path => path.slice(5)).sort()
        : (await filesystem.readdir("/out")).map(entry => entry.name).sort(), names);
      for (const name of names) {
        const output = route === "bytes" ? files.get(`/out/${name}`)! : await filesystem.readFile(`/out/${name}`);
        const defaultCsv = selector === undefined && !shown;
        if (!defaultCsv) assert.deepEqual([...output.slice(0, 2)], [255, 254]);
        assert.equal(new TextDecoder(defaultCsv ? "utf-8" : "utf-16le").decode(output), shown
          ? '2.00\n"12,345.00"\n25.38\n40.10%\n15/01/2024\n05:35\n5:36:58\n15:41:46\n"café"\n'
          : `2\n12345\n25.378\n40.1%\n01/15/2024\n05:35:31.20\n05:36:58.032\n15:41:46.06656\n${defaultCsv ? "café" : '"café"'}\n`);
      }
    });
  }
}
