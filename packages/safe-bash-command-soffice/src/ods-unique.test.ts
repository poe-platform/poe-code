import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, readZipArchiveEntries, createSofficeCommand, runSofficeCli } from "./index.js";

for (const cached of [false, true]) it(`exports a qualified fixed UNIQUE array (cached=${cached})`, async () => {
  const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
    <office:body><office:spreadsheet><table:table table:name="Data">
    ${[4, 8, 4, 3].map((value, index) => `<table:table-row><table:table-cell office:value-type="float" office:value="${value}"/>
    <table:table-cell ${index === 0 ? 'table:formula="of:=COM.MICROSOFT.UNIQUE([.A1:.A4])" table:number-matrix-columns-spanned="1" table:number-matrix-rows-spanned="3"' : ""}
    ${cached && index < 3 ? `office:value-type="float" office:value="${[4, 8, 3][index]}"` : ""}/></table:table-row>`).join("")}
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const original = input.slice();
  const args = ["--headless", "--convert-to", "xlsx", "/input.ods"];
  const files = new Map([["/input.ods", input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.xlsx")!;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ods", input);
  const command = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(command.exitCode, 0);
  assert.deepEqual(readZipArchiveEntries(await readFuseFile(fs, "/input.xlsx")), readZipArchiveEntries(output));
  assert.deepEqual(await readFuseFile(fs, "/input.ods"), original);
  assert.deepEqual(files.get("/input.ods"), original);
  const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml"));
  assert.ok(xml.includes('<f t="array" ref="B1:B3">_xlfn.UNIQUE(A1:A4)</f>'), xml);
  for (const [column, values] of [["A", [4, 8, 4, 3]], ["B", [4, 8, 3]]] as const) {
    for (const [index, value] of values.entries()) {
      const cell = xml.split(`r="${column}${index + 1}"`)[1]!.split("</c>")[0]!;
      assert.ok(cell.includes(`<v>${value}</v>`), cell);
    }
  }
  for (const source of ["ods", "xlsx"]) {
    const csv = await runSofficeCli(["--headless", "--convert-to", "csv", `/input.${source}`], files);
    assert.equal(csv.exitCode, 0, csv.stderr);
    assert.equal(new TextDecoder().decode(files.get("/input.csv")), "4,4\n8,8\n4,3\n3,\n");
  }
});
