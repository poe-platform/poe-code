import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

for (const [formula, count] of [["TRUE()", 9], ["FALSE()", 0], ["[.A1]=1", 1], ["[.A1]=0", 7]] as const) {
  for (const corner of [true, false]) for (const range of ["Sheet1.A1:Sheet1.C3", "Sheet1.A1:Sheet1.Y1000"]) {
    it(`prints conditional blank metadata: ${formula}, ${range}, populated corner=${corner}`, async () => {
      const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`
        <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0">
        <office:automatic-styles><style:style style:name="Highlight" style:family="table-cell"><style:table-cell-properties fo:background-color="#00ff00"/></style:style></office:automatic-styles>
        <office:body><office:spreadsheet><table:table table:name="Sheet1" table:print-ranges="Sheet1.A1:Sheet1.C3">
        <table:table-row><table:table-cell office:value-type="float" office:value="1"/></table:table-row>
        <table:table-row/><table:table-row><table:table-cell table:number-columns-repeated="2"/><table:table-cell ${corner ? 'office:value-type="float" office:value="2"' : ""}/></table:table-row>
        <calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="${range}"><calcext:condition calcext:value="formula-is(${formula})" calcext:apply-style-name="Highlight" calcext:base-cell-address="Sheet1.A1"/></calcext:conditional-format></calcext:conditional-formats>
        </table:table></office:spreadsheet></office:body></office:document-content>`) });
      const original = input.slice();
      let reference: Uint8Array | undefined;
      for (const route of ["sdk", "command"]) {
        const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.ods", input);
        const args = ["--headless", "--convert-to", "pdf", "/input.ods"];
        let stderr = "";
        const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const output = route === "sdk" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const fills = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor?.g === 1 && path.fillColor.r === 0 && path.fillColor.b === 0);
        assert.equal(fills.length, count + (formula === "[.A1]=0" && !corner ? 1 : 0));
        assert.deepEqual(route === "sdk" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), original);
        if (reference) assert.deepEqual(output, reference);
        reference = output;
      }
    });
  }
}

// LibreOffice core sc/qa/unit/data/ods/tdf134161.ods
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
it("refuses the original workbook with unsupported controls without replacing its destination", async () => {
  const { readFile } = await import("node:fs/promises");
  const input = await readFile(new URL("./fixtures/tdf134161.ods", import.meta.url));
  const original = new Uint8Array(input);
  const destination = new Uint8Array([1, 2, 3]);
  const files = new Map<string, Uint8Array>([["/input.ods", input], ["/input.pdf", destination]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.ods"], files);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("Unsupported ODS worksheet control in 'VRSN'"), result.stderr);
  assert.equal(files.get("/input.pdf"), destination);
  assert.deepEqual(new Uint8Array(files.get("/input.ods")!), original);
});
