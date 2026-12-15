import assert from "node:assert/strict";
import test from "node:test";
import { createZipCodec } from "@poe-code/office-package";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/lazy-optional.js";
import { xlsxFormat } from "../../src/commands/ssconvert/formats/xlsx.js";
import { odsFormat } from "../../src/commands/ssconvert/formats/ods.js";

test("published ssconvert formats preserve sheet views through the shell", async t => {
  const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ss}"><sheetViews><sheetView workbookViewId="0" zoomScale="75" showGridLines="0">` +
      '<pane xSplit="1" ySplit="2" topLeftCell="B3" state="frozen"/></sheetView></sheetViews>' +
      '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Header 東京</t></is></c></row>' +
      '<row r="2"><c r="A2"><v>7</v></c><c r="B2"><f>A2*3</f><v>21</v></c></row></sheetData></worksheet>'
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const shell = new Shell({ fs }).use(ssconvertCommands({ formats: [xlsxFormat, odsFormat] }));
  t.after(() => shell.dispose());
  for (const command of ["ssconvert --recalc /input.xlsx /direct.xlsx", "ssconvert /direct.xlsx /output.ods", "ssconvert /output.ods /roundtrip.xlsx"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const zip = createZipCodec();
  const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
  for (const path of ["/direct.xlsx", "/roundtrip.xlsx"]) {
    const archive = await zip.readZipArchive(await readFuseFile(fs, path), limits, t.signal);
    const entry = archive.entries.find(part => part.name === "xl/worksheets/sheet1.xml")!;
    const chunks: Uint8Array[] = [];
    for await (const chunk of zip.decodeZipEntry(entry, limits, t.signal)) chunks.push(chunk);
    const sheet = parseXml(Buffer.concat(chunks).toString());
    const view = sheet.children.find(node => node.localName === "sheetViews")!.children[0]!;
    const attributes = Object.fromEntries(view.attributes.map(a => [a.localName, a.value]));
    assert.equal(attributes.zoomScale, "75", path);
    assert.equal(attributes.showGridLines, "0", path);
    const pane = view.children.find(node => node.localName === "pane")!;
    const frozen = Object.fromEntries(pane.attributes.map(a => [a.localName, a.value]));
    assert.equal(frozen.xSplit, "1", path);
    assert.equal(frozen.ySplit, "2", path);
    assert.equal(frozen.topLeftCell, "B3", path);
    assert.equal(frozen.state, "frozen", path);
    const row = sheet.children.find(node => node.localName === "sheetData")!.children[1]!;
    assert.equal(row.children[0]!.children.find(node => node.localName === "v")!.text, "7");
    assert.equal(row.children[1]!.children.find(node => node.localName === "v")!.text, "21");
    assert.equal(row.children[1]!.children.find(node => node.localName === "f")!.text, "A2*3");
  }
});
