import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

// LibreOffice pivot-table/with-strings-integers-and-dates.xlsx, exported to ODS;
// Data!E3:E7 contain untyped numeric serials 0, 1, 59, 60, 61 with date styles.
for (const target of ["pdf", "standard", "shown"]) {
  it(`preserves raw ODS dates in ${target} through async and command routes`, async () => {
    const source = await readFile(new URL("./fixtures/raw-dates.ods", import.meta.url));
    const files = new Map([["/raw.ods", source]]);
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/raw.ods", source);
    const spec = target === "pdf" ? "pdf"
      : `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,${target === "shown"},false,false,2`;
    const args = ["--headless", "--convert-to", spec, "/raw.ods"];
    const path = target === "pdf" ? "/raw.pdf" : "/raw-Data.csv";
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const command = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs:filesystem, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.equal(command.exitCode, 0);
    const output = files.get(path)!;
    assert.deepEqual(await readFuseFile(filesystem, path), output, "command/async parity");
    const text = target === "pdf" ? PdfDocument.load(output).getPage(2).extractText() : new TextDecoder().decode(output);
    for (const date of ["1899-12-30", "1899-12-31", "1900-02-27", "1900-02-28", "1900-03-01"])
      assert.ok(text.includes(`${date} 00:00:00`), `${date} missing from ${text}`);
    assert.deepEqual(files.get("/raw.ods"), source);
    assert.ok(source.equals(await readFuseFile(filesystem, "/raw.ods")));
  });
}
