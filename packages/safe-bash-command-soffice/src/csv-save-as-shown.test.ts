import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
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
      const files = new Map([[input, bytes]]), filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, input, bytes);
      const args = ["--convert-to", selector === undefined && !shown ? "csv" : `csv:Text - txt - csv (StarCalc):44,34,65535,1,,0,true,true,${shown},false,false,${selector ?? 0}`, "--outdir", "/out", input];
      const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args,
        { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
      const names = selector === -1 ? ["book-First.csv", "book-Second.csv"] : selector === 2 ? ["book-Second.csv"] : ["book.csv"];
      assert.deepEqual(route === "bytes" ? [...files.keys()].filter(path => path.startsWith("/out/")).map(path => path.slice(5)).sort()
        : (await readFuseDirectory(filesystem, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), names);
      for (const name of names) {
        const output = route === "bytes" ? files.get(`/out/${name}`)! : await readFuseFile(filesystem, `/out/${name}`);
        const defaultCsv = selector === undefined && !shown;
        if (!defaultCsv) assert.deepEqual([...output.slice(0, 2)], [255, 254]);
        assert.equal(new TextDecoder(defaultCsv ? "utf-8" : "utf-16le").decode(output), shown
          ? '2.00\n"12,345.00"\n25.38\n40.10%\n15/01/2024\n05:35\n5:36:58\n15:41:46\n"café"\n'
          : `2\n12345\n25.378\n40.1%\n01/15/2024\n05:35:31.20\n05:36:58.032\n15:41:46.06656\n${defaultCsv ? "café" : '"café"'}\n`);
      }
    });
  }
}

for (const extension of ["ods", "xlsx"] as const) for (const selector of [undefined, 2, -1]) {
  it(`truncates standard date seconds in ${extension}, selector=${selector}`, async () => {
    const book = XLSX.utils.book_new();
    for (const name of ["First", "Second"]) {
      const sheet = XLSX.utils.aoa_to_sheet([
        [42796.284856015031, 42536.515057493059, 42796 + 11.3 / 86400, 42796.99999652778],
        [42796.284856015031, 42536.515057493059, 42796 + 11.3 / 86400, 42796.99999652778]
      ]);
      for (const column of ["A", "B", "C", "D"]) {
        sheet[`${column}1`]!.z = "m/d/yy";
        sheet[`${column}2`]!.z = 'm/d/yy" "h:mm';
      }
      XLSX.utils.book_append_sheet(book, sheet, name);
    }
    const input = `/dates.${extension}`;
    const files = new Map([[input, new Uint8Array(XLSX.write(book, { type: "array", bookType: extension }))]]);
    const spec = selector === undefined ? "csv" : `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,${selector}`;
    const result = await runSofficeCli(["--convert-to", spec, input], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const names = selector === -1 ? ["dates-First.csv", "dates-Second.csv"] : selector === 2 ? ["dates-Second.csv"] : ["dates.csv"];
    const row = ["03/02/2017 06:50:11", "06/15/2016 12:21:40", "03/02/2017 00:00:11", "03/02/2017 23:59:59"];
    for (const name of names) {
      const output = XLSX.read(files.get(`/${name}`)!, { type: "array", raw: true });
      assert.deepEqual(XLSX.utils.sheet_to_json(output.Sheets[output.SheetNames[0]!]!, { header: 1 }), [row, row]);
    }
  });
}
