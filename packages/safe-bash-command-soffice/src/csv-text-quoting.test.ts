import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const source = createStoredZipArchive({
  "xl/styles.xml": encode('<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>'),
  "xl/sharedStrings.xml": encode('<sst><si><t>007</t></si></sst>'),
  "xl/worksheets/sheet1.xml": encode(`<worksheet><sheetData>
    <row><c t="inlineStr"><is><t>name</t></is></c><c t="inlineStr"><is><t>qty</t></is></c><c t="inlineStr"><is><t>code</t></is></c><c t="inlineStr"><is><t>when</t></is></c><c t="inlineStr"><is><t>ok</t></is></c></row>
    <row><c t="inlineStr"><is><t>Alice</t></is></c><c><v>3</v></c><c t="s"><v>0</v></c><c s="1"><v>45306</v></c><c t="b"><v>1</v></c></row>
    <row><c t="str"><f>"Bob"</f><v>Bob</v></c><c t="n"><f>5/2</f><v>2.5</v></c><c t="inlineStr"><is><t>42</t></is></c><c t="d"><v>2024-02-29</v></c><c t="b"><f>1=0</f><v>0</v></c></row>
    <row><c t="inlineStr"><is><t>A,&quot;B&quot;</t></is></c><c><v>7</v></c><c t="inlineStr"><is><t></t></is></c><c/><c t="e"><v>#DIV/0!</v></c></row>
  </sheetData></worksheet>`)
});
const quoted = '"name","qty","code","when","ok"\n"Alice",3,"007",2024-01-15,TRUE\n"Bob",2.5,"42",2024-02-29,FALSE\n"A,""B""",7,"",,#DIV/0!\n';
const automatic = 'name,qty,code,when,ok\nAlice,3,007,2024-01-15,TRUE\nBob,2.5,42,2024-02-29,FALSE\n"A,""B""",7,,,#DIV/0!\n';

for (const route of ["sync", "async", "file"]) for (const [options, expected] of [
  ["44,34,76,1,,0,true", quoted],
  ["44,34,76,1", quoted],
  ["44,34,76,1,,0,false", automatic],
  ["44,34,76", automatic],
  ["", automatic]
]) it(`quotes text cells by type (${route}, ${options || "default"})`, async () => {
  const args = ["--headless", "--convert-to", options ? `csv:Text - txt - csv (StarCalc):${options}` : "csv", "/types.xlsx"];
  const files = new Map([["/types.xlsx", source]]);
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/types.xlsx", source);
  const result = await (route === "file"
    ? runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } })
    : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
  assert.equal(result.exitCode, 0);
  const output = route === "file" ? await readFuseFile(filesystem, "/types.csv") : files.get("/types.csv");
  assert.equal(new TextDecoder().decode(output), expected);
});

for (const route of ["sync", "async", "file"]) it(`preserves imported CSV number and text types (${route})`, async () => {
  const bytes = encode('name,count,code\nAlice,3,"007"\n');
  const files = new Map([["/input.csv", bytes]]), filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.csv", bytes);
  const args = ["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,true", "--outdir", "/out", "/input.csv"];
  const result = await (route === "file" ? runSofficeFileCli(args, { filesystem:filesystem,
    stdout: { async write() {} }, stderr: { async write() {} } }) : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
  assert.equal(result.exitCode, 0);
  const output = route === "file" ? await readFuseFile(filesystem, "/out/input.csv") : files.get("/out/input.csv");
  assert.equal(new TextDecoder().decode(output), '"name","count","code"\n"Alice",3,"007"\n');
});
