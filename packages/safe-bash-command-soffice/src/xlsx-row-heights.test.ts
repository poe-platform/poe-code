import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const height of [13, 26]) it(`preserves XLSX default and explicit row heights across routes (${height}pt)`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const source = createStoredZipArchive({
    "xl/styles.xml": encode('<styleSheet><fills><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill></fills><cellXfs><xf fillId="0"/></cellXfs></styleSheet>'),
    "xl/worksheets/sheet1.xml": encode(`<worksheet><sheetFormatPr defaultRowHeight="${height}"/><sheetData><row r="1"><c t="inlineStr"><is><t>start</t></is></c></row><row r="3" ht="39.500000000000001" customHeight="1"><c/></row><row r="4" hidden="1" ht="99"><c/></row><row r="5" ht="NaN"><c/></row><row r="6"><c t="str"><f>""</f><v/></c></row><row r="341" ht="80"/></sheetData><mergeCells><mergeCell ref="A3:B4"/></mergeCells></worksheet>`)
  });
  let expected: Uint8Array | undefined;
  for (const route of ["sync", "async", "command"]) {
    const files = new Map([["/input.xlsx", source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", source);
    const args = ["--convert-to", "html", "/input.xlsx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const output = route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html")!;
    const rows = new TextDecoder().decode(output).split("<tr").slice(1);
    assert.equal(rows.length, 5);
    assert.deepEqual(rows.map(row => row.slice(0, row.indexOf(">"))), [height, height, 39.5, height, height].map(value => ` style="height:${value}pt"`));
    assert.ok(rows[2]!.includes('colspan="2"'));
    assert.ok(!rows[2]!.includes("rowspan"));
    assert.ok(rows[3]!.includes('background-color:#00FF00'));
    if (expected) assert.deepEqual(output, expected);
    expected = output;
  }
});
