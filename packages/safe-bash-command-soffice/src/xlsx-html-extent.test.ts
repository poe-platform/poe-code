import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

// Apache POI (Apache-2.0), test-data/spreadsheet/FormatChoiceTests.xlsx,
// revision 52401ba0d834014c098a60873f24022ee401df3f. Native HTML has 4/53 rows.
const source = new Uint8Array(readFileSync(new URL("./fixtures/format-choice.xlsx", import.meta.url)));
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

it("trims formatting-only XLSX HTML tails with identical command and SDK output", async () => {
  let expected: Uint8Array | undefined;
  for (const route of ["sync", "async", "command"]) {
    const input = source.slice(), files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--convert-to", "html", "/input.xlsx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { assert.fail(decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const output = route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html")!;
    assert.deepEqual(decode(output).split('<table cellspacing="0">').slice(1).map(table => table.split("</table>")[0]!.split("<tr").length - 1), [4, 53]);
    if (expected) assert.deepEqual(output, expected);
    expected = output;
    assert.deepEqual(input, source);
    assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.xlsx") : files.get("/input.xlsx"), source);
    assert.equal(runSofficeCliSync(["--convert-to", "csv", "/input.xlsx"], files).exitCode, 0);
    assert.equal(decode(files.get("/input.csv")).trimEnd().split("\n").length, 4);
  }
});

for (const [name, cell, merge, count] of [
  ["font only", '<c r="A7" s="1"/>', "", 1],
  ["empty shared string", '<c r="A7" t="s"><v>0</v></c>', "", 1],
  ["empty formula", '<c r="A7" t="str"><f>""</f><v/></c>', "", 7],
  ["visible text", '<c r="A7" t="inlineStr"><is><t>end</t></is></c>', "", 7],
  ["fill", '<c r="A7" s="2"/>', "", 7],
  ["border", '<c r="A7" s="3"/>', "", 7],
  ["merge", "", '<mergeCells><mergeCell ref="A7:B9"/></mergeCells>', 9]
] as const) it(`retains meaningful HTML extent and interior coordinates: ${name}`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "xl/sharedStrings.xml": encode('<sst><si><t/></si></sst>'),
    "xl/styles.xml": encode('<styleSheet><fonts><font/><font><b/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill></fills><borders><border/><border><bottom style="thin"/></border></borders><cellXfs><xf/><xf fontId="1"/><xf fillId="1"/><xf borderId="1"/></cellXfs></styleSheet>'),
    "xl/worksheets/sheet1.xml": encode(`<worksheet><dimension ref="A1:D341"/><sheetData><row r="1"><c t="inlineStr"><is><t>start</t></is></c></row><row r="7">${cell}</row><row r="341"><c s="1"/></row></sheetData>${merge}</worksheet>`)
  });
  const files = new Map([["/input.xlsx", input]]);
  const result = runSofficeCliSync(["--convert-to", "html", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = decode(files.get("/input.html"));
  assert.equal(html.split("<tr").length - 1, count);
  if (name === "fill") assert.ok(html.includes('style="background-color:#00FF00"'));
  if (name === "merge") assert.ok(html.includes('colspan="2" rowspan="3"'));
  if (name === "visible text") assert.ok(html.split("<tr")[7]!.includes("end"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const command = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "html", "/input.xlsx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { assert.fail(decode(bytes)); } }
  });
  assert.equal(command.exitCode, 0);
  assert.equal(decode(await readFuseFile(fs, "/input.html")), html);
});
