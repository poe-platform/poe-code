import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xls/database.xls at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573. XLSX controls are native exports
// with the drawing removed; the no-filter control also removes the filter and its name.
const xls = readFileSync(new URL("../../spreadsheet-format-xls/src/fixtures/database.xls", import.meta.url));
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;

for (const variant of ["xls", "filter", "no-filter"]) for (const route of ["async", "command"]) {
  it(`${route} preserves ${variant} worksheet filter metadata and data`, async () => {
    const source = variant === "xls" ? xls : readFileSync(new URL(`./fixtures/database-${variant}.xlsx`, import.meta.url));
    const path = variant === "xls" ? "/input.xls" : "/input.xlsx";
    const files = new Map([[path, source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, path, source);
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", path];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "async" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
    const parts = readZipArchiveEntries(output);
    const book = parseXml(new TextDecoder().decode(parts.get("xl/workbook.xml")!));
    assert.deepEqual(book.children.find(n => n.localName === "sheets")!.children.map(s => attribute(s, "name")), ["Sheet1", "Sheet2", "Sheet3"]);
    const sheet = parseXml(new TextDecoder().decode(parts.get("xl/worksheets/sheet1.xml")!));
    const filter = sheet.children.find(n => n.localName === "autoFilter");
    const name = book.children.find(n => n.localName === "definedNames")!.children.find(n => attribute(n, "name") === "_xlnm._FilterDatabase");
    if (variant === "no-filter") { assert.equal(filter, undefined); assert.equal(name, undefined); }
    else {
      assert.ok(filter); assert.equal(attribute(filter, "ref"), "A1:D6");
      assert.ok(name); assert.equal(attribute(name, "hidden"), "1"); assert.equal(attribute(name, "localSheetId"), "0");
      assert.equal(name.text, "'Sheet1'!$A$1:$D$6");
    }
    const rows = sheet.children.find(n => n.localName === "sheetData")!.children;
    assert.deepEqual(rows.filter(r => attribute(r, "hidden") === "1").map(r => attribute(r, "r")), ["2", "3", "5", "6"]);
    const strings = parseXml(new TextDecoder().decode(parts.get("xl/sharedStrings.xml")!)).children.map(s => s.children[0]!.text);
    assert.deepEqual(rows.map(r => r.children.map(c => {
      if (attribute(c, "t") === "inlineStr") return c.children.find(n => n.localName === "is")!.children[0]!.text;
      const value = c.children.find(n => n.localName === "v")!.text;
      return attribute(c, "t") === "s" ? strings[Number(value)] : value;
    })), [["Col1", "Col2", "Col3", "Col4"], ["1", "2", "3", "4"], ["8", "7", "6", "5"],
      ["9", "10", "11", "12"], ["16", "15", "14", "13"], ["17", "18", "19", "20"]]);
    assert.equal(Buffer.compare(route === "async" ? files.get(path)! : await readFuseFile(fs, path), source), 0);
  });
}
