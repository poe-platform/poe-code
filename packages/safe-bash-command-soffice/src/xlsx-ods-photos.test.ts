import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const s = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pr = "http://schemas.openxmlformats.org/package/2006/relationships";
const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP4z8DAAMIM////ZwAAHu8E/KPItPcAAAAASUVORK5CYII=", "base64"));

function workbook(variant = "ordinary"): Uint8Array {
  const entries: Record<string, Uint8Array> = {
    "[Content_Types].xml": encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'),
    "_rels/.rels": encode(`<Relationships xmlns="${pr}"><Relationship Id="book" Type="${r}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": encode(`<workbook xmlns="${s}" xmlns:r="${r}"><sheets><sheet name="Budget" sheetId="1" r:id="first"/><sheet name="Notes" sheetId="2" r:id="second"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": encode(`<Relationships xmlns="${pr}"><Relationship Id="first" Type="${r}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="second" Type="${r}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`),
    "xl/worksheets/sheet1.xml": encode(`<worksheet xmlns="${s}" xmlns:r="${r}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>Cost</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Tea</t></is></c><c r="B2"><v>12.5</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Total</t></is></c><c r="B3"><f>B2*2</f><v>25</v></c></row></sheetData><drawing r:id="drawing"/></worksheet>`),
    "xl/worksheets/sheet2.xml": encode(`<worksheet xmlns="${s}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Ready</t></is></c><c r="B1" t="b"><v>1</v></c></row></sheetData></worksheet>`),
    "xl/worksheets/_rels/sheet1.xml.rels": encode(`<Relationships xmlns="${pr}"><Relationship Id="drawing" Type="${r}/drawing" Target="../drawings/photo.xml"/></Relationships>`),
    "xl/drawings/_rels/photo.xml.rels": encode(`<Relationships xmlns="${pr}"><Relationship Id="photo" Type="${r}/image" Target="${variant === "external" ? 'https://example.invalid/photo.png" TargetMode="External' : "../media/photo.png"}"/></Relationships>`),
    "xl/drawings/photo.xml": encode(`<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:rel="${r}"><xdr:oneCellAnchor><xdr:from><xdr:col>3</xdr:col><xdr:colOff>${variant === "offset" ? 91440 : 0}</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>${variant === "offset" ? 45720 : 0}</xdr:rowOff></xdr:from><xdr:ext cx="190500" cy="190500"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="Color &amp; square"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip rel:embed="photo"/>${variant === "cropped" ? '<a:srcRect l="10000"/>' : ""}<a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`),
    "xl/media/photo.png": png
  };
  if (variant === "scalar") entries["xl/worksheets/sheet1.xml"] = encode(decode(entries["xl/worksheets/sheet1.xml"]!).replace("<f>B2*2</f>", ""));
  if (variant === "two-cell") entries["xl/drawings/photo.xml"] = encode(decode(entries["xl/drawings/photo.xml"]!).replaceAll("oneCellAnchor", "twoCellAnchor"));
  if (variant === "missing") delete entries["xl/media/photo.png"];
  return createStoredZipArchive(entries);
}

function descendants(node: XmlElement, name: string): XmlElement[] {
  return [...(node.localName === name ? [node] : []), ...node.children.flatMap(child => descendants(child, name))];
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;

for (const variant of ["ordinary", "offset", "scalar", "missing", "external", "cropped", "two-cell"]) it(`preserves anchored XLSX photos in ODS (${variant})`, async () => {
  const source = workbook(variant), snapshot = source.slice(), fs = createMemoryFuseFileSystem(), previous = encode("previous ODS");
  await writeFuseFile(fs, "/workbook.xlsx", source);
  await writeFuseFile(fs, "/workbook.ods", previous);
  let stderr = "";
  const result = await runSofficeFileCli(["--headless", "--convert-to", "ods:calc8", "/workbook.xlsx"], {
    filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode(bytes); } }
  });
  const fails = ["missing", "external", "cropped", "two-cell"].includes(variant);
  assert.equal(result.exitCode, fails ? 1 : 0, stderr);
  const output = await readFuseFile(fs, "/workbook.ods");
  if (fails) {
    assert.ok(stderr.includes("XLSX worksheet photo"), stderr);
    assert.deepEqual(output, previous);
  } else {
    assert.equal(stderr, "");
    const entries = readZipArchiveEntries(output), content = parseXml(decode(entries.get("content.xml")!));
    const tables = descendants(content, "table");
    assert.deepEqual(tables.map(table => attribute(table, "table:name")), ["Budget", "Notes"]);
    const frames = descendants(tables[0]!, "frame");
    assert.equal(frames.length, 1, "anchored photo must survive ODS export");
    const frame = frames[0]!;
    assert.equal(attribute(frame, "draw:name"), "Color & square");
    for (const axis of ["width", "height"]) assert.ok(Math.abs(parseFloat(attribute(frame, `svg:${axis}`)!) - 190500 / 914400) < 0.00001);
    assert.equal(parseFloat(attribute(frame, "svg:x")!), variant === "offset" ? 0.1 : 0);
    assert.equal(parseFloat(attribute(frame, "svg:y")!), variant === "offset" ? 0.05 : 0);
    let row = 0, anchor = "";
    for (const element of tables[0]!.children.filter(n => n.localName === "table-row")) {
      let column = 0;
      for (const cell of element.children) {
        if (descendants(cell, "frame").length) anchor = `${row}:${column}`;
        column += Number(attribute(cell, "table:number-columns-repeated") ?? 1);
      }
      row += Number(attribute(element, "table:number-rows-repeated") ?? 1);
    }
    assert.equal(anchor, "1:3", "photo remains anchored at D2");
    const href = attribute(descendants(frame, "image")[0]!, "xlink:href")!;
    assert.deepEqual(entries.get(href), png, "original PNG bytes are preserved");
    const manifest = parseXml(decode(entries.get("META-INF/manifest.xml")!));
    assert.ok(descendants(manifest, "file-entry").some(n => attribute(n, "manifest:full-path") === href && attribute(n, "manifest:media-type") === "image/png"));
    const cells = descendants(tables[0]!, "table-cell");
    assert.ok(cells.some(n => attribute(n, "office:value") === "12.5"));
    assert.ok(cells.some(n => attribute(n, "table:formula") === (variant === "scalar" ? undefined : "of:=[.B2]*2") && attribute(n, "office:value") === "25"));
    assert.ok(descendants(tables[1]!, "table-cell").some(n => attribute(n, "office:boolean-value") === "true"));
    if (variant === "ordinary") {
      const files = new Map([["/workbook.xlsx", source]]);
      const buffered = await runSofficeCli(["--convert-to", "ods:calc8", "/workbook.xlsx"], files);
      assert.equal(buffered.exitCode, 0, buffered.stderr);
      assert.deepEqual(readZipArchiveEntries(files.get("/workbook.ods")!).get(href), png);
    }
  }
  assert.deepEqual(source, snapshot);
  assert.deepEqual(await readFuseFile(fs, "/workbook.xlsx"), snapshot);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["workbook.ods", "workbook.xlsx"]);
});

for (const mode of ["output-limit", "cancel"]) it(`keeps XLSX photo ODS output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel ODS conversion");
  const source = workbook(), previous = encode("previous ODS");
  await writeFuseFile(fs, "/workbook.xlsx", source);
  await writeFuseFile(fs, "/workbook.ods", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "ods:calc8", "/workbook.xlsx"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? { maxOutputBytes: 10 } : {},
    inputBudget: { check() { if (mode === "cancel") controller.abort(failure); } },
    stdout: { async write() {} }, stderr: { async write() {} }
  }), error => mode === "output-limit" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/workbook.xlsx"), source);
  assert.deepEqual(await readFuseFile(fs, "/workbook.ods"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["workbook.ods", "workbook.xlsx"]);
});
