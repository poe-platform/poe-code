import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const retained of [false, true]) test(`XLSX conversion preserves workbook sheets and cell types (${retained ? "retained" : "buffered"})`, async () => {
  const input = await readFile(new URL("./fixtures/orders.xlsx", import.meta.url));
  const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/book.xlsx"];
  let output: Uint8Array;
  if (retained) {
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/book.xlsx", input);
    let stderr = "";
    const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    output = await readFuseFile(filesystem, "/out/book.xlsx");
    assert.deepEqual(await readFuseFile(filesystem, "/book.xlsx"), new Uint8Array(input));
  } else {
    const files = new Map<string, Uint8Array>([["/book.xlsx", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/out/book.xlsx")!;
    assert.deepEqual(files.get("/book.xlsx"), input);
  }
  const entries = readZipArchiveEntries(output);
  const xml = (name: string) => new TextDecoder().decode(entries.get(name)!);
  const workbook = xml("xl/workbook.xml");
  assert.ok(workbook.includes('name="Orders"'), workbook);
  assert.ok(workbook.includes('name="Customers"'), workbook);
  const orders = xml("xl/worksheets/sheet1.xml");
  assert.ok(orders.includes('<c r="B2" s="1"><v>3</v></c>'), orders);
  assert.ok(orders.includes('<c r="C2" s="1"><v>2.5</v></c>'), orders);
  const formulaCell = parseXml(orders).children.find(node => node.localName === "sheetData")!.children
    .flatMap(row => row.children).find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === "D2"))!;
  assert.equal(formulaCell.attributes.find(attribute => attribute.localName === "s")?.value, "1");
  assert.equal(formulaCell.children.find(node => node.localName === "f")?.text, "B2*C2");
  assert.equal(formulaCell.children.find(node => node.localName === "v")?.text, "7.5");
  assert.ok(orders.includes('<c r="E2" s="2"><v>45306</v></c>'), orders);
  const styles = parseXml(xml("xl/styles.xml"));
  const dateStyle = styles.children.find(node => node.localName === "cellXfs")!.children[2]!;
  const formatId = dateStyle.attributes.find(attribute => attribute.localName === "numFmtId")!.value;
  const dateFormat = styles.children.find(node => node.localName === "numFmts")!.children.find(node =>
    node.attributes.some(attribute => attribute.localName === "numFmtId" && attribute.value === formatId))!;
  assert.equal(dateFormat.attributes.find(attribute => attribute.localName === "formatCode")!.value, "yyyy-mm-dd");
  assert.ok(xml("xl/worksheets/sheet2.xml").includes('<c r="A2" s="1" t="inlineStr"><is><t>Alice</t></is></c>'));
});
