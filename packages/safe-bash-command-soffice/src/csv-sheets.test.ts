import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeFileCli } from "./index.js";

for (const extension of ["xlsx", "ods"] as const) for (const route of ["bytes", "file"]) {
  for (const selector of ["-1", "2", "0", ""]) it(`${route} ${extension} CSV sheet selector ${selector || "omitted"}`, async () => {
    const book = XLSX.utils.book_new();
    for (const [name, rows] of [["Jan", [["month", "sales"], ["jan", 10]]], ["Feb", [["month", "sales"], ["feb", 20]]], ["Notes", [["remember the milk"]]]] as const)
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows.map(row => [...row])), name);
    const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: extension }));
    const input = `/book.${extension}`, files = new Map([[input, bytes]]), fs = new MemoryFileSystem();
    await fs.writeFile(input, bytes);
    const args = ["--headless", "--convert-to", `csv:Text - txt - csv (StarCalc):59,34,76,1,,0,true,true,false,false,false,${selector}`, "--outdir", "/out", input];
    let stdout = "", stderr = "";
    const filesystem = new Proxy(fs, { get(target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file I/O forbidden"); };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, { filesystem,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    if ("stdout" in result) stdout = result.stdout;
    const expected = selector === "-1" ? ["book-Feb.csv", "book-Jan.csv", "book-Notes.csv"] : selector === "2" ? ["book-Feb.csv"] : ["book.csv"];
    assert.deepEqual(route === "bytes" ? [...files.keys()].filter(path => path.startsWith("/out/")).map(path => path.slice(5)).sort() : (await fs.readdir("/out")).map(entry => entry.name).sort(), expected);
    for (const name of expected) {
      const output = route === "bytes" ? files.get(`/out/${name}`)! : await fs.readFile(`/out/${name}`);
      assert.equal(new TextDecoder().decode(output), name.includes("Notes") ? '"remember the milk"\n' : name.includes("Feb") ? '"month";"sales"\n"feb";"20"\n' : '"month";"sales"\n"jan";"10"\n');
      if (selector === "-1" || selector === "2") assert.ok(stdout.includes(`Writing sheet ${name.slice(5, -4)} -> /out/${name}`), stdout);
    }
  });
}

for (const extension of ["xlsx", "ods"] as const) for (const route of ["bytes", "file"]) it(`${route} ${extension} rejects missing sheets without replacing destinations`, async () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["new"]]), "Jan");
  const input = `/book.${extension}`, bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: extension }));
  const saved = new TextEncoder().encode("saved"), files = new Map([[input, bytes], ["/book.csv", saved], ["/book-Jan.csv", saved]]);
  const fs = new MemoryFileSystem();
  for (const [path, contents] of files) await fs.writeFile(path, contents);
  const args = ["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,2", input];
  const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, { filesystem: fs, stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 1);
  for (const path of ["/book.csv", "/book-Jan.csv"]) assert.deepEqual(route === "bytes" ? files.get(path) : await fs.readFile(path), saved);
  assert.deepEqual((await fs.readdir("/")).map(entry => entry.name).sort(), [...files.keys()].map(path => path.slice(1)).sort());
});
