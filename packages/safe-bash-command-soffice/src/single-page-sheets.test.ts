import {xlsxMetadata} from "./xlsx-parts.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ods = createStoredZipArchive({
  mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
  "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row><table:table-row table:number-rows-repeated="498"><table:table-cell/></table:table-row><table:table-row><table:table-cell office:value-type="float" office:value="9"><text:p>9</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`)
});
const sheet = (text: string) => encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row></sheetData></worksheet>`);
const xlsx = createStoredZipArchive({
  ...Object.fromEntries(Object.entries(xlsxMetadata("Visible")).map(([path, xml]) => [path, encode(xml)])),
  "xl/worksheets/sheet1.xml": sheet("VISIBLE"), "xl/worksheets/sheet2.xml": sheet("HIDDEN"),
  "xl/workbook.xml": encode('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Visible" sheetId="1" r:id="a"/><sheet name="Hidden" sheetId="2" state="hidden" r:id="b"/></sheets></workbook>'),
  "xl/_rels/workbook.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Id="a" Target="worksheets/sheet1.xml"/><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Id="b" Target="worksheets/sheet2.xml"/></Relationships>')
});
const inputs = { ods, xlsx, xls: new Uint8Array(readFileSync(new URL("./fixtures/numeric-general.xls", import.meta.url))), csv: encode("value\n1\n") };
const saved = encode("existing PDF");

for (const route of ["map", "file", "command"]) {
  it(`exports SinglePageSheets without modifying the input (${route})`, async () => {
    for (const [extension, input] of Object.entries(route === "map" ? inputs : {ods})) {
      for (const existing of [false, true]) {
        const path = `/input.${extension}`, files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
        if (existing) files.set("/input.pdf", saved);
        for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
        const args = ["--headless", "--convert-to", 'pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}', path];
        let stderr = "";
        const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
        const result = route === "map" ? await runSofficeCli(args, files)
          : route === "file" ? await runSofficeFileCli(args, { filesystem:fs, ...io })
          : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
        assert.equal(result.exitCode, 0, `${extension}: ${route}: ${"stderr" in result ? result.stderr : stderr}`);
        const bytes = route === "map" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
        const pdf = PdfDocument.load(bytes);
        assert.equal(pdf.pageCount, extension === "xlsx" ? 2 : extension === "xls" ? 3 : 1, `${extension}: ${route}`);
        if (extension === "xlsx") assert.equal(pdf.extractText().trim().split("\n").filter(Boolean).join(" "), "VISIBLE HIDDEN");
        if (extension === "ods") {
          assert.ok(pdf.getPage(0).height > 6000);
          assert.equal(pdf.extractText().trim().split("\n").filter(Boolean).join(" "), "1 9");
        }
        assert.deepEqual(files.get(path), input);
        assert.deepEqual(await readFuseFile(fs, path), input);
        await fs.destroy();
      }
    }
  });
}

it("keeps ordinary spreadsheet pagination for false, bare boolean and invalid FilterData", async () => {
  for (const filter of [undefined, '{"SinglePageSheets":{"type":"boolean","value":"false"}}', '{"SinglePageSheets":true}', '{invalid']) {
    const files = new Map([["/input.ods", ods]]);
    const result = await runSofficeCli(["--convert-to", filter ? `pdf:calc_pdf_Export:${filter}` : "pdf", "/input.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(PdfDocument.load(files.get("/input.pdf")!).pageCount > 1);
  }
});
