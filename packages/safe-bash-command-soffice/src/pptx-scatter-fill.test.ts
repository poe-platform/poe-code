import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/scatter-square10.pptx", import.meta.url));
const solid = (color: string) => `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>`;
const red = { r: 1, g: 0, b: 0 }, green = { r: 0, g: 1, b: 0 }, black = { r: 0, g: 0, b: 0 };

async function convert(markerFill = "", seriesFill = "", overrides = "", symbol = "square") {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement, parent = ""): string {
    if (node.localName === "scatterStyle") return '<c:scatterStyle val="marker"/>';
    if (node.localName === "marker") return `<c:marker><c:symbol val="${symbol}"/><c:size val="10"/>${markerFill}</c:marker>`;
    if (parent === "ser" && node.localName === "spPr") return "";
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName)).join("")}${node.localName === "ser" ? seriesFill + overrides : ""}</${node.name}>`;
  }
  entries.set(path, new TextEncoder().encode(write(parseXml(new TextDecoder().decode(entries.get(path))))));
  const input = createStoredZipArchive(Object.fromEntries(entries)), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/deck.pptx", input);
    let stderr = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    return PdfDocument.load(await readFuseFile(fs, "/deck.pdf")).getPage(0).evaluateDisplayList().paths;
  } finally { await fs.destroy(); }
}

it("uses LibreOffice's automatic marker blue independently of series shape fill", async () => {
  const blue = { r: 0.6, g: 0.8, b: 1 };
  for (const seriesFill of ["", solid("FF0000")]) {
    const paths = await convert("", seriesFill);
    assert.deepEqual(paths.filter(p => p.fillColor).map(p => p.fillColor), [blue, blue, blue]);
  }
  const paths = await convert("", solid("FF0000"), `<c:dPt><c:idx val="1"/><c:marker>${solid("00FF00")}</c:marker></c:dPt>`);
  assert.deepEqual(paths.filter(p => p.fillColor).map(p => p.fillColor), [blue, green, blue]);
});

it("uses authored scatter marker fill independently of series shape fill, preserving geometry", async () => {
  const baseline = await convert();
  for (const seriesFill of ["", solid("00FF00")]) {
    const paths = await convert(solid("FF0000"), seriesFill);
    assert.deepEqual(paths.filter(p => p.fillColor).map(p => p.fillColor), [red, red, red]);
    assert.deepEqual(paths.map(({ fillColor: _color, ...path }) => path), baseline.map(({ fillColor: _color, ...path }) => path));
  }
  assert.deepEqual(await convert("", solid("FF0000")), baseline);
});

it("applies point marker fills by index with series fallback and inherited circle symbols", async () => {
  const baseline = await convert(solid("FF0000"), "", "", "circle");
  const overrides = `<c:dPt><c:idx val="2"/><c:marker>${solid("000000")}</c:marker></c:dPt><c:dPt><c:idx val="0"/>${solid("000000")}<c:marker>${solid("00FF00")}</c:marker></c:dPt>`;
  const paths = await convert(solid("FF0000"), solid("00FF00"), overrides, "circle");
  assert.deepEqual(paths.filter(p => p.fillColor).map(p => p.fillColor), [green, red, black]);
  assert.deepEqual(paths.map(({ fillColor: _color, ...path }) => path), baseline.map(({ fillColor: _color, ...path }) => path));
  assert.deepEqual(await convert(solid("FF0000"), "", `<c:dPt><c:idx val="1"/>${solid("00FF00")}</c:dPt>`, "circle"), baseline);
});
