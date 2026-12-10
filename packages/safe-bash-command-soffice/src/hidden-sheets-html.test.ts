import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const names = ["Green", "Red", "Blue", "Yellow"];
const values = ["first-visible", "private-cell-value", "third-visible", "last-visible"];
function workbook(extension: string, state: 0 | 1 | 2): Uint8Array {
  if (extension === "xlsx") {
    const book = XLSX.utils.book_new();
    for (const [index, name] of names.entries()) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[values[index]]]), name);
    book.Workbook = { Sheets: names.map((name, index) => ({ name, Hidden: index === 1 ? state : 0 })) };
    return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
  }
  return createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">
    <office:automatic-styles><style:style style:name="red" style:family="table"><style:table-properties table:display="${state ? "false" : "true"}"/></style:style></office:automatic-styles>
    <office:body><office:spreadsheet>${names.map((name, index) => `<table:table table:name="${name}"${index === 1 ? ' table:style-name="red"' : ""}><table:table-row><table:table-cell office:value-type="string"><text:p>${values[index]}</text:p></table:table-cell></table:table-row></table:table>`).join("")}</office:spreadsheet></office:body></office:document-content>`) });
}

for (const extension of ["xlsx", "ods"]) for (const state of extension === "xlsx" ? [0, 1, 2] as const : [0, 1] as const) {
  it(`exports only visible ${extension} sheets with route parity (state=${state})`, async () => {
    const source = workbook(extension, state), path = `/input.${extension}`;
    const args = ["--convert-to", "html", path];
    const files = new Map([[path, source]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const html = new TextDecoder().decode(files.get("/input.html"));
    assert.equal(html.includes("Red"), state === 0);
    assert.equal(html.includes(values[1]!), state === 0);
    let previous = -1;
    for (const index of state ? [0, 2, 3] : [0, 1, 2, 3]) {
      const position = html.indexOf(values[index]!);
      assert.ok(position > previous, html);
      previous = position;
    }
    assert.equal(html.split("</table>").length - 1, state ? 3 : 4);
    if (extension === "xlsx") assert.equal(html.split('<li><a href="').length - 1, state ? 3 : 4);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, path, source);
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(command.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), files.get("/input.html"));
    assert.deepEqual(await readFuseFile(fs, path), source);
    const syncFiles = new Map([[path, source], ["/input.html", new TextEncoder().encode("existing")]]);
    const sync = runSofficeCliSync(args, syncFiles);
    assert.equal(sync.exitCode, extension === "xlsx" ? 0 : 1);
    assert.equal(new TextDecoder().decode(syncFiles.get("/input.html")), extension === "xlsx" ? html : "existing");
    assert.deepEqual(files.get(path), source);
  });
  if (state) it(`preserves hidden ${extension} PDF omission and explicit CSV selection (state=${state})`, async () => {
    const path = `/input.${extension}`, files = new Map([[path, workbook(extension, state)]]);
    const pdf = await runSofficeCli(["--convert-to", "pdf", path], files);
    assert.equal(pdf.exitCode, 0, pdf.stderr);
    const document = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(document.pageCount, 3);
    assert.ok(!document.extractText().includes(values[1]!));
    const csv = await runSofficeCli(["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,2", path], files);
    assert.equal(csv.exitCode, 0, csv.stderr);
    assert.equal(new TextDecoder().decode(files.get("/input-Red.csv")), `${values[1]}\n`);
  });
}
