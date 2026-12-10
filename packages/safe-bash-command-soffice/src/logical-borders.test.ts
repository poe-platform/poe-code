import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createBiffWriter } from "@poe-code/spreadsheet-format-xls/biff";
import { biffNode } from "@poe-code/spreadsheet-format-xls/biff-metadata";
import { readXlsx } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 100000 } };
const expected = [["Bottom", "1", "0:0:0"], ["Left", "2", "FFFF:0:0"], ["Right", "1", "0:0:FFFF"], ["Top", "1", "0:0:0"]];

async function fixture(kind: string): Promise<Uint8Array> {
  if (kind === "xls") return createBiffWriter(8)({ sheets: [{ id: "data", name: "Data", cells: [{ row: 0, column: 0, value: { kind: "number", value: 42 },
    style: { gnumeric: biffNode("Style", {}, "", [biffNode("StyleBorder", {}, "", expected.map(([name, Style, Color]) => biffNode(name!, { Style: Number(Style), Color: Color! })))]) } }] }] }, [], context);
  const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const [left, right] = kind === "logical" ? ["start", "end"] : ["left", "right"];
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="t" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet xmlns="${ss}"><borders><border><${left} style="medium"><color rgb="FFFF0000"/></${left}><${right} style="thin"><color rgb="FF0000FF"/></${right}><top style="thin"/><bottom style="thin"/></border></borders><cellXfs><xf borderId="0"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ss}"><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>`
  };
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

for (const kind of ["physical", "logical", "xls"]) for (const format of ["pdf", "xlsx"]) {
  it(`preserves asymmetric colored borders from ${kind} through soffice ${format} in both APIs`, async t => {
    t.mock.method(Date, "now", () => Date.UTC(2000, 0, 1));
    const input = await fixture(kind), path = `/input.${kind === "xls" ? "xls" : "xlsx"}`, output = `/out/input.${format}`;
    const args = ["--convert-to", format, "--outdir", "/out", path];
    const files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, path, input);
    const buffered = await runSofficeCli(args, files);
    assert.equal(buffered.exitCode, 0, buffered.stderr);
    assert.equal(buffered.stderr, "");
    let stderr = "";
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(command.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const bytes = files.get(output)!;
    assert.deepEqual(await readFuseFile(fs, output), bytes);
    if (format === "xlsx") {
      const book = await readXlsx(bytes, context);
      const border = metadataNode(book.sheets[0]!.cells[0]!.style?.gnumeric)!.children.find(n => n.name === "StyleBorder");
      assert.deepEqual(border?.children.map(n => [n.name, n.attributes.Style, n.attributes.Color]).sort(), expected);
    } else {
      const pdf = PdfDocument.load(bytes);
      assert.ok(pdf.extractText().includes("42"));
      const lines = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.strokeColor).filter(path => {
        const [a, b] = path.segments.slice(-2);
        return a?.kind === "move" && b?.kind === "line" && a.x === b.x && a.y !== b.y;
      });
      assert.equal(lines.length, 2, "both vertical edges survive the intermediary");
      assert.ok(lines.some(line => line.strokeColor?.r === 1 && line.strokeColor.b === 0));
      assert.ok(lines.some(line => line.strokeColor?.b === 1 && line.strokeColor.r === 0));
      assert.ok(lines.find(line => line.strokeColor?.r === 1)!.strokeWidth > lines.find(line => line.strokeColor?.b === 1)!.strokeWidth, "medium remains wider than thin");
    }
  });
}
