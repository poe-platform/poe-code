import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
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
  const xml = decoder.decode(parts.get(sheetPath)).replace('ref="A1:G1"', 'ref="A1:G2"')
    .replace("</sheetData>", '<row r="2"><c r="G2" t="s"><v>0</v></c><c r="F2" s="0" t="s"><v>0</v></c></row></sheetData>');
  return createStoredZipArchive({ ...Object.fromEntries(parts), [sheetPath]: encoder.encode(xml) });
}

for (const geometry of ["widthless", "explicit", "overlapping"]) it(`preserves column default fonts for future cells (${geometry})`, async () => {
  // Derived from LibreOffice core 8d2c7f9, sc/qa/unit/data/xlsx/tdf122716_font_with_charset.xlsx (MPL-2.0).
  // Column G inherits the distinct Courier New 18pt bold red font, including charset 177.
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/column-default-font.xlsx", import.meta.url))));
  if (geometry !== "widthless") {
    const columns = geometry === "explicit" ? '<col min="7" max="7" style="3" width="23.5" customWidth="1"/>'
      : '<col min="6" max="8" style="3" width="23.5" bestFit="1" hidden="1"/><col min="6" max="6" style="0"/><col min="7" max="7" style="1"/><col min="7" max="7" style="3"/><col min="7" max="7"/>';
    parts.set(sheetPath, encoder.encode(decoder.decode(parts.get(sheetPath)).replace('<col min="7" max="7" style="3"/>', columns)));
  }
  const input = createStoredZipArchive(Object.fromEntries(parts));
  const expectedFont = { name: "Courier New", sz: "18", b: "1", color: "FFFF0000", charset: "177" };
  let previous: Map<string, Uint8Array> | undefined;
  for (const route of ["async", "command"]) {
    async function convert(source: Uint8Array) {
      const files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
      await fs.mkdir("/out"); await fs.writeFile("/input.xlsx", source);
      const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.xlsx"];
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(decoder.decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(route === "async" ? files.get("/input.xlsx") : await fs.readFile("/input.xlsx"), source);
      assert.deepEqual((await fs.readdir("/")).map(entry => entry.name), ["input.xlsx", "out"]);
      return readZipArchiveEntries(route === "async" ? files.get("/out/input.xlsx")! : await fs.readFile("/out/input.xlsx"));
    }
    const output = await convert(input);
    if (previous) assert.deepEqual(output, previous);
    previous = output;
    const sheet = parseXml(decoder.decode(output.get(sheetPath)));
    const columns = sheet.children.find(n => n.localName === "cols")!.children;
    const column = columns.find(n => Number(attr(n, "min")) <= 7 && Number(attr(n, "max")) >= 7)!;
    const actual = font(output, attr(column, "style"));
    for (const [key, value] of Object.entries(expectedFont)) assert.equal(actual[key], value, key);
    assert.equal(attr(column, "width"), geometry === "widthless" ? undefined : "23.5");
    assert.equal(attr(column, "customWidth"), geometry === "explicit" ? "1" : undefined);
    assert.equal(attr(column, "hidden"), geometry === "overlapping" ? "1" : undefined);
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
      assert.equal(cellFont(reopened).name, address === "G2" ? "Courier New" : "Liberation Sans");
    }
  }
  const sentinel = encoder.encode("existing output");
  const files = new Map([["/input.xlsx", input], ["/out/input.xlsx", sentinel]]);
  assert.equal(runSofficeCliSync(["--convert-to", "xlsx", "--outdir", "/out", "/input.xlsx"], files).exitCode, 1);
  assert.deepEqual(files.get("/out/input.xlsx"), sentinel);
  assert.deepEqual(files.get("/input.xlsx"), input);
});
