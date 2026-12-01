import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { xlsxMetadata } from "./xlsx-parts.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const source = createStoredZipArchive({
  ...Object.fromEntries(Object.entries(xlsxMetadata("Sheet1")).map(([path, xml]) => [path, encode(xml)])),
  "xl/worksheets/sheet1.xml": encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>item</t></is></c><c r="B1" t="inlineStr"><is><t>qty</t></is></c><c r="C1" t="inlineStr"><is><t>price</t></is></c><c r="D1" t="inlineStr"><is><t>total</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>widget</t></is></c><c r="B2"><v>3</v></c><c r="C2"><v>2.5</v></c><c r="D2"><f>B2*C2</f><v></v></c></row>
    <row r="3"><c r="A3" t="inlineStr"><is><t>gadget</t></is></c><c r="B3"><v>4</v></c><c r="C3"><v>10</v></c><c r="D3"><f>B3*C3</f><v/></c></row>
    <row r="4"><c r="A4" t="inlineStr"><is><t>sum</t></is></c><c r="B4"><f>SUM(B2:B3)</f></c><c r="D4"><f>SUM(D2:D3)</f></c></row>
    <row r="5"><c r="A5" t="inlineStr"><is><t>label</t></is></c><c r="B5"><f>IF(D4&gt;40,&quot;big&quot;,&quot;small&quot;)</f></c></row>
  </sheetData></worksheet>`)
});
const expected = "item,qty,price,total\nwidget,3,2.5,7.5\ngadget,4,10,40\nsum,7,,47.5\nlabel,big,,\n";

for (const route of ["sync", "async", "file"]) for (const format of route === "sync" ? ["csv", "html"] : ["csv", "html", "pdf", "xlsx"]) {
  it(`calculates uncached XLSX formulas for ${format} (${route})`, async () => {
    const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/calc.xlsx"];
    let output: Uint8Array;
    if (route === "file") {
      const fs = new MemoryFileSystem();
      await fs.writeFile("/calc.xlsx", source);
      const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
        const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
      } });
      let stderr = "";
      const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      assert.equal(result.exitCode, 0, stderr);
      output = await fs.readFile(`/output/calc.${format}`);
      assert.deepEqual((await fs.readdir("/")).map(entry => entry.name).sort(), ["calc.xlsx", "output"]);
    } else {
      const files = new Map([["/calc.xlsx", source]]);
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get(`/output/calc.${format}`)!;
    }
    if (format === "xlsx") {
      const files = new Map([["/result.xlsx", output]]);
      assert.equal(runSofficeCliSync(["--convert-to", "csv", "/result.xlsx"], files).exitCode, 0);
      assert.equal(new TextDecoder().decode(files.get("/result.csv")), expected);
    } else if (format === "csv") assert.equal(new TextDecoder().decode(output), expected);
    else {
      const text = format === "pdf" ? PdfDocument.load(output).extractText() : new TextDecoder().decode(output);
      for (const value of ["7.5", "47.5", "big"]) assert.ok(text.includes(value), text);
    }
  });
}

for (const route of ["sync", "async", "file"]) it(`uses typed cached inputs and cross-sheet dependencies (${route})`, async () => {
  const bytes = createStoredZipArchive({
    "xl/workbook.xml": encode('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" r:id="first"/><sheet name="Data" r:id="second"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": encode('<Relationships><Relationship Id="first" Target="worksheets/sheet1.xml"/><Relationship Id="second" Target="worksheets/sheet2.xml"/></Relationships>'),
    "xl/sharedStrings.xml": encode('<sst><si><t>sh_x0061_red</t></si></sst>'),
    "xl/worksheets/sheet1.xml": encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1"><c r="A1"><f>A10+Data!A1</f></c><c r="B1"><f>999</f><v>0</v></c><c r="C1" t="b"><f>1=1</f><v>0</v></c><c r="D1" t="str"><f>"cached"</f><v/></c></row>
      <row r="2"><c r="A2" t="str"><f>Data!B1&amp;" result"</f></c><c r="B2"><f>1&lt;2</f></c><c r="C2"><f>1/0</f></c><c r="D2"><f>IF(C1,100,B1+1)</f></c></row>
      <row r="3"><c r="A3"><f>"_x0041_"</f></c></row>
      <row r="10"><c r="A10"><f>2+3</f><v/></c></row>
    </sheetData></worksheet>`),
    "xl/worksheets/sheet2.xml": encode('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>7*6</f></c><c r="B1" t="s"><v>0</v></c></row></sheetData></worksheet>')
  });
  const args = ["--convert-to", "csv", "/typed.xlsx"];
  let output: Uint8Array;
  if (route === "file") {
    const filesystem = new MemoryFileSystem(); await filesystem.writeFile("/typed.xlsx", bytes);
    const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
    assert.equal(result.exitCode, 0);
    output = await filesystem.readFile("/typed.csv");
  } else {
    const files = new Map([["/typed.xlsx", bytes]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/typed.csv")!;
  }
  assert.deepEqual(new TextDecoder().decode(output).trimEnd().split("\n").filter(row => row.split(",").some(value => value !== "")),
    ["47,0,FALSE,", "shared result,TRUE,#DIV/0!,1", "_x0041_,,,", "5,,,"]);
});

for (const route of ["sync", "async", "file"]) for (const format of route === "sync" ? ["html"] : ["html", "pdf"]) {
  it(`calculates formulas on every exported worksheet (${route}, ${format})`, async () => {
    const metadata = xlsxMetadata("First");
    const bytes = createStoredZipArchive({
      ...Object.fromEntries(Object.entries(metadata).map(([path, xml]) => [path, encode(xml)])),
      "xl/workbook.xml": encode(metadata["xl/workbook.xml"].replace("</sheets>", '<sheet name="Second" sheetId="2" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="second"/></sheets>')),
      "xl/_rels/workbook.xml.rels": encode(metadata["xl/_rels/workbook.xml.rels"].replace("</Relationships>", '<Relationship Id="second" Target="worksheets/sheet2.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/></Relationships>')),
      "xl/worksheets/sheet1.xml": encode('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>20+3</f></c></row></sheetData></worksheet>'),
      "xl/worksheets/sheet2.xml": encode('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>First!A1*2</f></c></row></sheetData></worksheet>')
    });
    const args = ["--convert-to", format, "/multi.xlsx"];
    let output: Uint8Array;
    if (route === "file") {
      const filesystem = new MemoryFileSystem(); await filesystem.writeFile("/multi.xlsx", bytes);
      const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0);
      output = await filesystem.readFile(`/multi.${format}`);
    } else {
      const files = new Map([["/multi.xlsx", bytes]]);
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get(`/multi.${format}`)!;
    }
    const text = format === "pdf" ? PdfDocument.load(output).extractText() : new TextDecoder().decode(output);
    for (const value of ["23", "46"]) assert.ok(text.includes(value), text);
  });
}

for (const route of ["sync", "async", "file"]) for (const cachedMaster of [false, true]) {
  it(`calculates shared XLSX dependents (${route}, cached master=${cachedMaster})`, async () => {
    const bytes = createStoredZipArchive({
      ...Object.fromEntries(Object.entries(xlsxMetadata("Sheet1")).map(([path, xml]) => [path, encode(xml)])),
      "xl/worksheets/sheet1.xml": encode(`<worksheet><sheetData>
        <row r="1"><c r="A1"><f t="shared" ref="A1:D2" si="0">A4+$A4+A$4+$A$4</f>${cachedMaster ? '<v>99</v>' : ''}</c><c r="B1"><f t="shared" si="0"/></c><c r="C1"><f t="shared" si="0"/><v>77</v></c><c r="D1" t="str"><f t="shared" si="0"/><v/></c></row>
        <row r="2"><c r="A2"><f t="shared" si="0"/></c><c r="B2"><f t="shared" si="0"/><v/></c></row>
        <row r="4"><c r="A4"><v>2</v></c><c r="B4"><v>3</v></c></row>
        <row r="5"><c r="A5"><v>5</v></c><c r="B5"><v>7</v></c></row>
      </sheetData></worksheet>`)
    });
    const args = ["--convert-to", "csv", "/shared.xlsx"];
    let output: Uint8Array;
    if (route === "file") {
      const filesystem = new MemoryFileSystem(); await filesystem.writeFile("/shared.xlsx", bytes);
      const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0);
      output = await filesystem.readFile("/shared.csv");
    } else {
      const files = new Map([["/shared.xlsx", bytes]]);
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/shared.csv")!;
    }
    assert.equal(new TextDecoder().decode(output), `${cachedMaster ? 99 : 8},10,77,\n14,17,,\n,,,\n2,3,,\n5,7,,\n`);
  });
}
