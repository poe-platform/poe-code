import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createStoredZipArchive} from "@poe-code/office-package/zip-sync";
import {xlsxMetadata} from "./xlsx-parts.js";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync} from "./index.js";

function workbook(border: boolean): Uint8Array {
  const metadata = xlsxMetadata("Flags");
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const sheet = (cells: string) => `<worksheet xmlns="${ns}"><sheetData>${cells}</sheetData><printOptions headings="1" gridLines="1"/></worksheet>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    ...metadata,
    "xl/workbook.xml": metadata["xl/workbook.xml"].replace("</sheets>", `<sheet name="Tests" sheetId="2" r:id="rId3" xmlns:r="${rel}"/></sheets>`),
    "xl/_rels/workbook.xml.rels": metadata["xl/_rels/workbook.xml.rels"].replace("</Relationships>",
      `<Relationship Id="rId3" Type="${rel}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`),
    "[Content_Types].xml": metadata["[Content_Types].xml"].replace("</Types>",
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><fonts><font/></fonts><fills><fill><patternFill patternType="none"/></fill></fills><borders><border/><border><left style="hair"/><right style="hair"/><top style="hair"/></border></borders><cellXfs><xf fontId="0" fillId="0" borderId="0"/><xf fontId="0" fillId="0" borderId="1"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": sheet('<row r="1"><c r="A1"><v>1</v></c></row>'),
    "xl/worksheets/sheet2.xml": sheet(`<row r="1"><c r="C1"><v>2</v></c></row><row r="73"><c r="C73" t="b"><v>0</v></c></row><row r="355"><c r="C355" s="${border ? 1 : 0}"/></row>`)
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
const original = workbook(true), control = workbook(false);
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];

it("CLI and async SDK omit distant border padding while preserving both sheets and all content", async () => {
  let expected: Uint8Array | undefined;
  for (const input of [control, original]) {
    const files = new Map([["/input.xlsx", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.xlsx"), input);
    const output = files.get("/out/input.pdf")!;
    expected ??= output;
    assert.deepEqual(output, expected);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 3);
    const last = pdf.getPage(2).extractText().split("\n").map(text => text.trim());
    assert.ok(last.includes("73"));
    assert.ok(!last.includes("74"));
    assert.ok(last.includes("FALSE"));

    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const cli = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(cli.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out/input.pdf"), output);
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
  }
});

it("unsupported sync PDF export preserves the existing destination", () => {
  const files = new Map([["/input.xlsx", original], ["/out/input.pdf", new TextEncoder().encode("existing PDF")]]);
  const before = new Map(files);
  assert.equal(runSofficeCliSync(args, files).exitCode, 1);
  assert.deepEqual(files, before);
});
