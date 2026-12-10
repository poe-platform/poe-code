import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const sheetPath = "xl/worksheets/sheet1.xml";
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function font(parts: Map<string, Uint8Array>, style: string | undefined) {
  const styles = parseXml(decoder.decode(parts.get("xl/styles.xml")));
  const xf = styles.children.find(n => n.localName === "cellXfs")!.children[Number(style ?? 0)]!;
  const node = styles.children.find(n => n.localName === "fonts")!.children[Number(attr(xf, "fontId"))]!;
  return Object.fromEntries(node.children.map(n => [n.localName, attr(n, "val") ?? attr(n, "rgb") ?? "1"]));
}
function appendRow(parts: Map<string, Uint8Array>) {
  const source = decoder.decode(parts.get(sheetPath));
  const cells = '<c r="G2" t="s"><v>0</v></c><c r="F2" s="0" t="s"><v>0</v></c>';
  const rowStart = source.indexOf('<row r="2"');
  const rowEnd = source.indexOf("/>", rowStart);
  const xml = (rowStart < 0 ? source.replace("</sheetData>", `<row r="2">${cells}</row></sheetData>`)
    : source.slice(0, rowEnd) + `>${cells}</row>` + source.slice(rowEnd + 2))
    .replace('ref="A1:G1"', 'ref="A1:G2"');
  return createStoredZipArchive({ ...Object.fromEntries(parts), [sheetPath]: encoder.encode(xml) });
}

for (const geometry of ["widthless", "explicit", "overlapping", "row-zero", "row-font", "row-zero-auto", "row-font-fixed"]) it(`preserves column default fonts for future cells (${geometry})`, async () => {
  // Derived from LibreOffice core 8d2c7f9, sc/qa/unit/data/xlsx/tdf122716_font_with_charset.xlsx (MPL-2.0).
  // Column G inherits the distinct Courier New 18pt bold red font, including charset 177.
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/column-default-font.xlsx", import.meta.url))));
  if (["explicit", "overlapping"].includes(geometry)) {
    const columns = geometry === "explicit" ? '<col min="7" max="7" style="3" width="23.5" customWidth="1"/>'
      : '<col min="6" max="8" style="3" width="23.5" bestFit="1" hidden="1"/><col min="6" max="6" style="0"/><col min="7" max="7" style="1"/><col min="7" max="7" style="3"/><col min="7" max="7"/>';
    parts.set(sheetPath, encoder.encode(decoder.decode(parts.get(sheetPath)).replace('<col min="7" max="7" style="3"/>', columns)));
  }
  const rowStyle = geometry.startsWith("row-zero") ? "0" : geometry.startsWith("row-font") ? "2" : undefined;
  if (geometry.startsWith("row-font")) parts.set("xl/styles.xml", encoder.encode(decoder.decode(parts.get("xl/styles.xml"))
    .replace('<charset val="0"/>', '<charset val="0"/><b/><color rgb="FF0000FF"/>')
    .replace('<xf numFmtId="0" fontId="2"', '<xf numFmtId="2" fontId="2"')));
  const rowHeight = geometry === "row-zero-auto" ? ' ht="25" customHeight="0"'
    : geometry === "row-font-fixed" ? ' ht="25" customHeight="1"' : "";
  if (rowStyle !== undefined) parts.set(sheetPath, encoder.encode(decoder.decode(parts.get(sheetPath))
    .replace("</sheetData>", `<row r="2" s="${rowStyle}" customFormat="1"${rowHeight}/></sheetData>`)));
  const input = createStoredZipArchive(Object.fromEntries(parts));
  const expectedFont = { name: "Courier New", sz: "18", b: "1", color: "FFFF0000", charset: "177" };
  let previous: Map<string, Uint8Array> | undefined;
  for (const route of ["async", "command"]) {
    async function convert(source: Uint8Array) {
      const files = new Map([["/input.xlsx", source]]), fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/out"); await writeFuseFile(fs, "/input.xlsx", source);
      const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.xlsx"];
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(decoder.decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(route === "async" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), source);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.xlsx", "out"]);
      return readZipArchiveEntries(route === "async" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx"));
    }
    const output = await convert(input);
    if (previous) assert.deepEqual(output, previous);
    previous = output;
    const sheet = parseXml(decoder.decode(output.get(sheetPath)));
    const columns = sheet.children.find(n => n.localName === "cols")!.children;
    const column = columns.find(n => Number(attr(n, "min")) <= 7 && Number(attr(n, "max")) >= 7)!;
    const actual = font(output, attr(column, "style"));
    for (const [key, value] of Object.entries(expectedFont)) assert.equal(actual[key], value, key);
    assert.equal(attr(column, "width"), ["explicit", "overlapping"].includes(geometry) ? "23.5" : undefined);
    assert.equal(attr(column, "customWidth"), geometry === "explicit" ? "1" : undefined);
    assert.equal(attr(column, "hidden"), geometry === "overlapping" ? "1" : undefined);
    if (rowStyle !== undefined) {
      const row = sheet.children.find(n => n.localName === "sheetData")!.children.find(n => attr(n, "r") === "2")!;
      assert.equal(attr(row, "customFormat"), "1");
      assert.equal(attr(row, "customHeight"), geometry === "row-font-fixed" ? "1" : undefined);
      assert.equal(attr(row, "ht"), rowHeight ? "25" : undefined);
      const rowFont = font(output, attr(row, "s"));
      const expected = rowStyle === "0"
        ? { name: "Liberation Sans", sz: "11", b: "0", color: "FF000000", charset: "204" }
        : { name: "Liberation Sans", sz: "11", b: "1", color: "FF0000FF", charset: "0" };
      for (const [key, value] of Object.entries(expected)) assert.equal(rowFont[key], value, key);
      const styles = parseXml(decoder.decode(output.get("xl/styles.xml")));
      const xf = styles.children.find(n => n.localName === "cellXfs")!.children[Number(attr(row, "s"))]!;
      assert.equal(attr(xf, "numFmtId"), rowStyle === "0" ? "0" : "2");
    }
    const cells = sheet.children.find(n => n.localName === "sheetData")!.children.flatMap(n => n.children);
    assert.equal(cells.length, 7);
    for (const address of ["D1", "G1"]) assert.deepEqual(font(output, attr(cells.find(n => attr(n, "r") === address)!, "s")), actual);
    const reopened = await convert(appendRow(output));
    const sourceControl = await convert(appendRow(parts));
    for (const address of ["G2", "F2"]) {
      const cellFont = (entries: Map<string, Uint8Array>) => {
        const rows = parseXml(decoder.decode(entries.get(sheetPath))).children.find(n => n.localName === "sheetData")!;
        const cell = rows.children.flatMap(n => n.children).find(n => attr(n, "r") === address)!;
        return font(entries, attr(cell, "s"));
      };
      assert.deepEqual(cellFont(reopened), cellFont(sourceControl));
      assert.equal(cellFont(reopened).name, address === "G2" && rowStyle === undefined ? "Courier New" : "Liberation Sans");
    }
  }
  const sentinel = encoder.encode("existing output");
  const files = new Map([["/input.xlsx", input], ["/out/input.xlsx", sentinel]]);
  assert.equal(runSofficeCliSync(["--convert-to", "xlsx", "--outdir", "/out", "/input.xlsx"], files).exitCode, 1);
  assert.deepEqual(files.get("/out/input.xlsx"), sentinel);
  assert.deepEqual(files.get("/input.xlsx"), input);
});
