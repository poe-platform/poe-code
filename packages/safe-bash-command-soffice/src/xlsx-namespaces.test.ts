import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
const encode = (text: string) => new TextEncoder().encode(text);

for (const prefix of ["", "ns0:", "a_very_long_namespace_prefix:"]) {
  for (const cached of [true, false]) it(`retains XLSX namespaces (${prefix || "default"}, cached=${cached})`, async () => {
    const xml = (body: string, namespace = main) => {
      const declaration = prefix ? `xmlns:${prefix.slice(0, -1)}` : "xmlns";
      // Build the same document with different lexical names, including end tags.
      return encode(body.split("<").map((part, index) => index === 0 ? part : "<" + (part.startsWith("/") ? "/" + prefix + part.slice(1) : prefix + part)).join("").replace(" NS", ` ${declaration}="${namespace}"`));
    };
    const fs = new MemoryFileSystem();
    await fs.writeFile("/book.xlsx", createStoredZipArchive({
      "xl/worksheets/sheet1.xml": xml(`<worksheet NS><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2.5</v></c><c r="C1"><v>3.25</v></c><c r="D1"><f>SUM(A1:C1)</f>${cached ? "<v>6.75</v>" : ""}</c><c r="E1" t="s"><v>0</v></c><c r="F1" s="1"><v>0</v></c></row></sheetData></worksheet>`),
      "xl/sharedStrings.xml": xml('<sst NS><si><r><t>shared &amp; </t></r><r><t>text</t></r></si></sst>'),
      "xl/styles.xml": xml('<styleSheet NS><numFmts><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>'),
      "xl/workbook.xml": xml('<workbook NS xmlns:long_relationship_prefix="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="1"/><sheets><sheet name="Numbers" long_relationship_prefix:id="one"/></sheets></workbook>'),
      "xl/_rels/workbook.xml.rels": xml('<Relationships NS><Relationship Id="one" Target="worksheets/sheet1.xml"/></Relationships>', relationships)
    }));
    for (const format of ["csv", "html"]) {
      const result = await runSofficeFileCli(["--headless", "--convert-to", format, "/book.xlsx"], {
        filesystem: fs, stdout: { async write() {} }, stderr: { async write() {} }
      });
      assert.equal(result.exitCode, 0);
      const output = new TextDecoder().decode(await fs.readFile(`/book.${format}`));
      if (format === "csv") assert.equal(output, "1,2.5,3.25,6.75,shared & text,1904-01-01\n");
      else { assert.ok(output.includes("Numbers")); assert.ok(output.includes("shared &amp; text")); }
    }
  });
}

it("honors nested namespace rebinding without interpreting foreign cells", async () => {
  const fs = new MemoryFileSystem();
  await fs.writeFile("/book.xlsx", createStoredZipArchive({
    "xl/worksheets/sheet1.xml": encode(`<x:worksheet xmlns:x="${main}"><x:sheetData><x:row>
      <x:c><x:v>1</x:v></x:c><x:c xmlns:x="urn:foreign"><x:v>99</x:v></x:c>
      <x:c><x:v>2</x:v></x:c><c xmlns="${main}"><v>3</v></c>
      <x:c><x:v xmlns:x="urn:foreign">99</x:v><x:v>4</x:v></x:c>
      </x:row></x:sheetData></x:worksheet>`)
  }));
  const result = await runSofficeFileCli(["--convert-to", "csv", "/book.xlsx"], {
    filesystem: fs, stdout: { async write() {} }, stderr: { async write() {} }
  });
  assert.equal(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await fs.readFile("/book.csv")), "1,2,3,4\n");
});
