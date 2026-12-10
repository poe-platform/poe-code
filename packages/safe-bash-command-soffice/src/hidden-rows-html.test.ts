import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

for (const route of ["sync", "async", "command"]) for (const hidden of ["1", "true", "0", "false"]) {
  it(`respects XLSX hidden rows without shifting links or fonts (${route}, ${hidden})`, async () => {
    const source = createStoredZipArchive({
      "xl/styles.xml": encode('<styleSheet><fonts><font/><font><b/></font></fonts><cellXfs><xf fontId="0"/><xf fontId="1"/></cellXfs></styleSheet>'),
      "xl/worksheets/sheet1.xml": encode(`<worksheet><sheetData><row hidden="${hidden}"><c t="inlineStr"><is><t>private-first</t></is></c></row><row r="3" hidden="${hidden}"><c t="inlineStr"><is><t>private-third</t></is></c></row><row><c s="1" t="inlineStr"><is><t>visible-fourth</t></is></c></row><row hidden="${hidden}"/><row><c t="inlineStr"><is><t>visible-sixth</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A4" location="sheet-1"/></hyperlinks></worksheet>`)
    });
    const path = "/input.xlsx", files = new Map([[path, source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, path, source);
    const args = ["--convert-to", "html", path];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { assert.fail(decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const html = decode(route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html"));
    const omitted = hidden === "1" || hidden === "true";
    assert.equal(html.includes("private-first"), !omitted);
    assert.equal(html.includes("private-third"), !omitted);
    assert.equal(html.split("<tr>").length - 1, omitted ? 3 : 6);
    assert.ok(html.includes('<td style="font-weight:bold"><a href="#sheet-1">visible-fourth</a></td>'), html);
    assert.ok(html.indexOf("visible-fourth") < html.indexOf("visible-sixth"));
    assert.deepEqual(route === "command" ? await readFuseFile(fs, path) : files.get(path), source);
    const csv = await runSofficeCli(["--convert-to", "csv", path], files);
    assert.equal(csv.exitCode, 0, csv.stderr);
    assert.equal(decode(files.get("/input.csv")), "private-first\n\nprivate-third\nvisible-fourth\n\nvisible-sixth\n");
  });
}

// LibreOffice sc/qa/unit/data/xls/database.xls at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
// The unhidden control clears only bit 0x20 in the four BIFF ROW flags.
for (const route of ["async", "command"]) for (const hidden of [true, false]) {
  it(`respects BIFF hidden rows through XLS conversion (${route}, hidden=${hidden})`, async () => {
    const source = new Uint8Array(readFileSync(new URL(`./fixtures/${hidden ? "hidden" : "unhidden"}-rows.xls`, import.meta.url)));
    const path = "/input.xls", files = new Map([[path, source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, path, source);
    const args = ["--convert-to", "html", path];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { assert.fail(decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const html = decode(route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html"));
    const firstTable = html.split('<table cellspacing="0">')[1]!.split("</table>")[0]!;
    const values = firstTable.split("</td>").slice(0, -1).map(cell => cell.slice(cell.lastIndexOf(">") + 1));
    assert.deepEqual(values, ["Col1", "Col2", "Col3", "Col4", ...(hidden ? [9, 10, 11, 12] :
      [1, 2, 3, 4, 8, 7, 6, 5, 9, 10, 11, 12, 16, 15, 14, 13, 17, 18, 19, 20]).map(String)]);
    assert.deepEqual(route === "command" ? await readFuseFile(fs, path) : files.get(path), source);
    const csv = await runSofficeCli(["--convert-to", "csv", path], files);
    assert.equal(csv.exitCode, 0, csv.stderr);
    assert.equal(decode(files.get("/input.csv")), "Col1,Col2,Col3,Col4\n1,2,3,4\n8,7,6,5\n9,10,11,12\n16,15,14,13\n17,18,19,20\n");
  });
}
