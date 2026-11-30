import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { retainSpreadsheetConversion } from "./retained-spreadsheet-conversion.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { xlsxMetadata } from "./xlsx-parts.js";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const strict = "http://purl.oclc.org/ooxml/spreadsheetml/main";
const encode = (text: string) => new TextEncoder().encode(text);

function workbook(prefix: string, cached = true, namespace = main): Uint8Array {
  const tag = (name: string) => prefix ? `${prefix}:${name}` : name;
  const element = (name: string, content = "", attrs = "") => `<${tag(name)}${attrs}>${content}</${tag(name)}>`;
  const root = (name: string, content: string) => element(name, content, ` xmlns${prefix ? `:${prefix}` : ""}="${namespace}"`);
  const cell = (ref: string, content: string, attrs = "") => element("c", content, ` r="${ref}"${attrs}`);
  return createStoredZipArchive({
    ...Object.fromEntries(Object.entries(xlsxMetadata("Values")).map(([path, xml]) => [path, encode(xml)])),
    "xl/worksheets/sheet1.xml": encode(root("worksheet", element("sheetData",
      element("row", [1, 2.5, 3.25].map((value, i) => cell(`${String.fromCharCode(65 + i)}1`, element("v", String(value)))).join("") +
        cell("D1", element("f", "SUM(A1:C1)") + (cached ? element("v", "6.75") : "")), ' r="1"') +
      element("row", cell("A2", element("v", "0"), ' t="s"') + cell("B2", element("v", "0"), ' s="1"') +
        cell("C2", element("is", element("t", "inline &amp; text")), ' t="inlineStr"') + cell("D2", element("v", "0.25"), ' s="2"'), ' r="2"')))),
    "xl/sharedStrings.xml": encode(root("sst", element("si", element("r", element("t", "shared &amp; ")) + element("r", element("t", "_x0041_"))))),
    "xl/styles.xml": encode(root("styleSheet", element("numFmts", element("numFmt", "", ' numFmtId="164" formatCode="yyyy-mm-dd"')) +
      element("cellXfs", element("xf", "", ' numFmtId="0"') + element("xf", "", ' numFmtId="164"') + element("xf", "", ' numFmtId="9"')))),
    "xl/workbook.xml": encode(root("workbook", element("workbookPr", "", ' date1904="1"') + element("sheets", element("sheet", "", ' name="Values" xmlns:relationshipPrefixLongerThanSixteen="http://schemas.openxmlformats.org/officeDocument/2006/relationships" relationshipPrefixLongerThanSixteen:id="one"')))),
    "xl/_rels/workbook.xml.rels": encode('<packageRelationships:Relationships xmlns:packageRelationships="http://schemas.openxmlformats.org/package/2006/relationships"><packageRelationships:Relationship Id="one" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><packageRelationships:Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><packageRelationships:Relationship Id="strings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></packageRelationships:Relationships>')
  });
}

async function convert(input: Uint8Array, format: string): Promise<Uint8Array> {
  const fs = new MemoryFileSystem();
  await fs.writeFile("/book.xlsx", input);
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  let stderr = "";
  const result = await runSofficeFileCli(["--headless", "--convert-to", format, "/book.xlsx"], {
    filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const extension = format.split(":")[0]!;
  assert.deepEqual((await fs.readdir("/")).map(entry => entry.name).sort(), [`book.${extension}`, "book.xlsx"].sort());
  return fs.readFile(`/book.${extension}`);
}

for (const prefix of ["", "ns0", "spreadsheetPrefixLongerThanSixteen"]) for (const cached of [true, false]) {
  it(`preserves numeric/formula cells, shared strings and styles (prefix=${prefix}, cached=${cached})`, async () => {
    const output = await convert(workbook(prefix, cached), "csv");
    assert.equal(new TextDecoder().decode(output), "1,2.5,3.25,6.75\nshared & A,1904-01-01,inline & text,25%\n");
  });
}

for (const format of ["txt", "html", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,true"]) {
  it(`preserves prefixed workbook contents for ${format}`, async () => {
    const actual = await convert(workbook("ns0"), format), expected = await convert(workbook(""), format);
    assert.deepEqual(actual, expected);
    const text = new TextDecoder().decode(actual);
    for (const value of [format === "html" ? "shared &amp; A" : "shared & A", "3.25", format.includes(":") ? "=SUM(A1:C1)" : "6.75"]) {
      assert.ok(text.includes(value), text);
    }
  });
}

it("recognizes the strict SpreadsheetML namespace", async () => {
  assert.deepEqual(await convert(workbook("s", true, strict), "csv"), await convert(workbook(""), "csv"));
});

it("resolves local namespace declarations and restores shadowed prefixes", async () => {
  const input = createStoredZipArchive({ "xl/worksheets/sheet1.xml": encode(`<s:worksheet xmlns:s="${main}"><s:sheetData>
    <s:row r="1"><s:c r="A1"><s:v xmlns:s="urn:foreign">99</s:v><s:v>1</s:v></s:c>
    <s:c r="B1"><other:v xmlns:other="${main}">2.5</other:v></s:c>
    <s:c r="C1"><v xmlns="${main}">3.25</v></s:c></s:row>
    <s:row xmlns:s="urn:foreign"><s:c><s:v>99</s:v></s:c></s:row>
    <s:row r="2"><s:c><s:v>6.75</s:v></s:c></s:row>
    </s:sheetData></s:worksheet>`) });
  assert.equal(new TextDecoder().decode(await convert(input, "csv")), "1,2.5,3.25\n6.75,,\n");
});

for (const prefix of ["", "ns0"]) it(`preserves namespace-aware retained PDF exports (prefix=${prefix})`, async () => {
  const fs = new MemoryFileSystem(), context = { fs, cwd: "/", env: {}, signal: new AbortController().signal };
  const storage = new PagedStorage(context), input = workbook(prefix);
  try {
    const source = { position: await storage.append(input), size: input.length };
    const output = await retainSpreadsheetConversion(storage, source, context, "pdf", "Values");
    const pdf = PdfDocument.load(await storage.read(output.position, output.size));
    const text = pdf.extractText();
    for (const value of ["1", "2.5", "3.25", "6.75", "shared & A", "1904-01-01", "inline & text", "25%"])
      assert.ok(text.includes(value), text);
  } finally { await storage.close(); }
  assert.deepEqual(await fs.readdir("/"), []);
});

it("rejects undeclared prefixes without replacing an existing output", async () => {
  const filesystem = new MemoryFileSystem();
  await filesystem.writeFile("/book.xlsx", createStoredZipArchive({
    "xl/worksheets/sheet1.xml": encode('<s:worksheet><s:row><s:c><s:v>1</s:v></s:c></s:row></s:worksheet>')
  }));
  await filesystem.writeFile("/book.csv", encode("keep me"));
  const result = await runSofficeFileCli(["--convert-to", "csv", "/book.xlsx"], {
    filesystem, stdout: { async write() {} }, stderr: { async write() {} }
  });
  assert.equal(result.exitCode, 1);
  assert.equal(new TextDecoder().decode(await filesystem.readFile("/book.csv")), "keep me");
  assert.deepEqual((await filesystem.readdir("/")).map(entry => entry.name).sort(), ["book.csv", "book.xlsx"]);
});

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
