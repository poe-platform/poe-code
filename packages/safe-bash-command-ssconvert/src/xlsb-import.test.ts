import { it } from "vitest";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Volume } from "memfs";
import { read, write, utils } from "@e965/xlsx";
import { createEngine } from "./engine.js";
import { runCommand } from "./cli.js";
import { createResourceIO } from "./io/index.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { xlsFormat } from "./formats/xls.js";
import { csvFormat } from "./formats/csv.js";
it("converts XLSB values, dates, hyperlinks and formulas through ssconvert while retaining XLS/XLSX imports", async () => {
  const volume = new Volume();
  const engine = createEngine({ formats: [xlsxFormat, xlsFormat, csvFormat],
    filesystem: createResourceIO({ cwd: "/", filesystem: {
      async read(path: string) { return [new Uint8Array(volume.readFileSync(path) as Uint8Array)]; },
      async write(path: string, bytes) { volume.writeFileSync(path, bytes); }
    } })
  });
  async function command(args: string[]) {
    const stderr: string[] = [];
    const result = await runCommand(args, engine, { signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(new TextDecoder().decode(bytes)); } } });
    assert.equal(result.exitCode, 0, stderr.join(""));
  }
  try {
    for (const name of ["date", "hyperlink", "sample"]) {
      const bytes = await readFile(new URL(`../../xlsx-ast/src/fixtures/xlsb/poi-${name}.xlsb`, import.meta.url));
      volume.writeFileSync(`/${name}.xlsb`, bytes);
      await command(["--recalc", `/${name}.xlsb`, `/${name}.xlsx`]);
      const output = read(volume.readFileSync(`/${name}.xlsx`), { cellNF: true });
      const original = read(bytes);
      assert.deepEqual(output.SheetNames, original.SheetNames);
      for (const sheet of original.SheetNames) for (const [address, cell] of Object.entries(original.Sheets[sheet]!)) {
        if (!address.startsWith("!")) assert.equal(output.Sheets[sheet]![address].v, cell.v, `${sheet}!${address}`);
      }
      if (name === "date") assert.equal(output.Sheets.Sheet1!.A1.z, "m/d/yy");
      if (name === "hyperlink") assert.equal(output.Sheets.Sheet1!.A1.l.Target, "http://tika.apache.org/");
      if (name === "sample") assert.equal(output.Sheets.Sheet1!.B10.f, "SUM(B1:B9)");
    }
    await command(["--recalc", "-O", "sheet=Sheet1", "/sample.xlsb", "/sample.csv"]);
    assert.equal(volume.readFileSync("/sample.csv", "utf8"), "Lorem,111\nipsum,222\ndolor,333\nsit,444\namet,555\nconsectetuer,666\nadipiscing,777\nelit,888\nNunc,999\nat,4995\n");
    const original = utils.book_new(); utils.book_append_sheet(original, utils.aoa_to_sheet([["value", 42]]), "Existing");
    for (const bookType of ["xls", "xlsx"] as const) {
      volume.writeFileSync(`/existing.${bookType}`, write(original, { bookType, type: "buffer" }));
      await command([`/existing.${bookType}`, `/existing-${bookType}.csv`]);
      assert.equal(volume.readFileSync(`/existing-${bookType}.csv`, "utf8"), "value,42\n");
    }
  } finally { await engine.dispose(); }
});
