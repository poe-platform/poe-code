import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const original = new Uint8Array(readFileSync(new URL("./fixtures/presentation-background.pptx", import.meta.url)));
const solid = (color: string, alpha = "") => `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${color}">${alpha}</a:srgbClr></a:solidFill></p:bgPr></p:bg>`;
const text = '<p:sp><p:spPr><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></p:spPr><a:p><a:t>SLIDE marker</a:t></a:p></p:sp>';
const part = (tag: string, background: string, content = "", attributes = "") => encode(`<p:${tag} xmlns:p="p" xmlns:a="a" xmlns:r="r" ${attributes}><p:cSld>${background}<p:spTree>${content}</p:spTree></p:cSld></p:${tag}>`);
const rel = (type: string, target: string) => encode(`<Relationships><Relationship Id="parent" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`);
function deck(slide = "", layout = "", master = "", width = 720, height = 540, attributes = "", content = text) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode(`<p:presentation><p:sldSz cx="${width * 12700}" cy="${height * 12700}"/></p:presentation>`),
    "ppt/slides/slide1.xml": part("sld", slide, content, attributes),
    "ppt/slides/_rels/slide1.xml.rels": rel("slideLayout", "../custom/layout.xml"),
    "ppt/custom/layout.xml": part("sldLayout", layout, "", attributes),
    "ppt/custom/_rels/layout.xml.rels": rel("slideMaster", "../masters/selected.xml"),
    "ppt/masters/selected.xml": part("sldMaster", master),
    "ppt/slideMasters/unrelated.xml": part("sldMaster", solid("0000FF"))
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "map" = "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/deck.pptx", input]]);
  await writeFuseFile(fs, "/deck.pptx", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/deck.pptx"];
  let diagnostic = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  try {
    const result = route === "map" ? await runSofficeCli(args, files) : route === "file"
      ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual(files.get("/deck.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "map" ? ["deck.pptx"] : ["deck.pdf", "deck.pptx"]);
    return PdfDocument.load(route === "map" ? files.get("/deck.pdf")! : await readFuseFile(fs, "/deck.pdf"));
  } finally { await fs.destroy(); }
}
function background(pdf: PdfDocument, color: readonly number[], width = 720, height = 540, pageIndex = 0) {
  const page = pdf.getPage(pageIndex);
  assert.equal(page.width, width); assert.equal(page.height, height);
  const raster = decodePngImage(page.renderToPng({scale: 0.25}));
  for (const pixel of [0, raster.width - 1, raster.width * (raster.height - 1), raster.width * raster.height - 1])
    assert.deepEqual(Array.from(raster.data.subarray(pixel * 4, pixel * 4 + 4)), [...color, 255]);
  if (color.some(channel => channel !== 255)) {
    const fill = page.evaluateDisplayList().paths[0];
    assert.ok(fill?.fillColor);
    assert.deepEqual(fill.segments.find(segment => segment.kind === "rect"), {kind: "rect", x: 0, y: 0, width, height});
  }
}
for (const route of ["command", "file", "map"] as const) it(`paints the attached red slide background beneath its content (${route})`, async () => {
  const pdf = await convert(original, route);
  assert.equal(pdf.pageCount, 1); assert.ok(pdf.extractText().includes("SLIDE marker"));
  background(pdf, [160, 20, 20]);
  const pixels = decodePngImage(pdf.getPage(0).renderToPng({scale: 0.25})).data;
  assert.ok(pixels.some((channel, index) => index % 4 === 1 && channel > 200), "source white text must remain visible above the red background");
  for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) assert.deepEqual(glyph.color, {r: 1, g: 1, b: 1});
});
for (const [width, height] of [[960, 540], [540, 720]] as const) it(`fills the entire ${width}x${height} slide`, async () => {
  const pdf = await convert(deck(solid("A01414"), "", "", width, height, "", ""));
  background(pdf, [160, 20, 20], width, height);
  const pixels = decodePngImage(pdf.getPage(0).renderToPng({scale: 0.25})).data;
  assert.ok(pixels.every((channel, index) => channel === [160, 20, 20, 255][index % 4]));
});
for (const [name, slide, layout, master, color] of [
  ["master inheritance", "", "", solid("A01414"), [160, 20, 20]],
  ["layout override", "", solid("00FF00"), solid("A01414"), [0, 255, 0]],
  ["slide override", solid("A01414"), solid("00FF00"), solid("0000FF"), [160, 20, 20]],
  ["absent background with a solid shape", "", "", "", [255, 255, 255]],
  ["explicit noFill", "<p:bg><p:bgPr><a:noFill/></p:bgPr></p:bg>", "", solid("A01414"), [255, 255, 255]],
  ["transparent solid", solid("A01414", '<a:alpha val="0"/>'), "", solid("00FF00"), [255, 255, 255]],
  ["half-transparent solid", solid("FF0000", '<a:alpha val="50000"/>'), "", "", [255, 128, 128]],
  ["explicit opaque solid", solid("A01414", '<a:alpha val="100000"/>'), "", "", [160, 20, 20]],
  ["layout noFill", "", "<p:bg><p:bgPr><a:noFill/></p:bgPr></p:bg>", solid("A01414"), [255, 255, 255]]
] as const) it(`preserves ${name} independently of master shape visibility`, async () => {
  const pdf = await convert(deck(slide, layout, master, 720, 540, 'showMasterSp="0"'));
  background(pdf, color);
  if (color.every(channel => channel === 255)) assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 0, "no background paint for transparent/default controls");
});
it("paints inherited fills beneath visible master text", async () => {
  const entries = readZipArchiveEntries(deck("", "", solid("A01414")));
  const master = '<p:sp><p:spPr><a:off x="914400" y="2743200"/><a:ext cx="4572000" cy="914400"/></p:spPr><a:p><a:t>MASTER marker</a:t></a:p></p:sp>';
  entries.set("ppt/masters/selected.xml", part("sldMaster", solid("A01414"), master));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  background(pdf, [160, 20, 20]);
  assert.ok(pdf.extractText().includes("MASTER marker"));
  const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 0.25}));
  const rowStart = raster.width * 54 * 4, rowEnd = raster.width * 60 * 4;
  assert.ok(raster.data.subarray(rowStart, rowEnd).some((value, index) => index % 4 === 0 && value < 80), "master text remains visible");
});
it("resets background state between slides", async () => {
  const entries = readZipArchiveEntries(deck(solid("A01414")));
  entries.set("ppt/slides/slide2.xml", part("sld", "", text));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  assert.equal(pdf.pageCount, 2);
  background(pdf, [160, 20, 20]); background(pdf, [255, 255, 255], 720, 540, 1);
});
it("paints before charts, pictures and slide text", async () => {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/presentation-chart.pptx", import.meta.url))));
  const chart = '<p:graphicFrame><p:xfrm><a:off x="914400" y="1828800"/><a:ext cx="5486400" cy="2743200"/></p:xfrm><c:chart xmlns:c="c" r:id="chart"/></p:graphicFrame>';
  const picture = '<p:pic><a:off x="7620000" y="1270000"/><a:ext cx="635000" cy="635000"/><a:blip r:embed="image"/></p:pic>';
  entries.set("ppt/slides/slide1.xml", part("sld", solid("A01414"), text + chart + picture));
  entries.set("ppt/slides/_rels/slide1.xml.rels", encode('<Relationships><Relationship Id="chart" Target="../charts/chart1.xml"/><Relationship Id="image" Target="../media/control.png"/></Relationships>'));
  entries.set("ppt/media/control.png", encodePng({width: 1, height: 1, data: Uint8Array.of(0, 255, 0, 255)}));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  background(pdf, [160, 20, 20]);
  const pixels = decodePngImage(pdf.getPage(0).renderToPng({scale: 0.25})).data;
  assert.ok(pixels.some((value, index) => index % 4 === 0 && value === 0 && pixels[index + 1] === 255), "picture remains visible");
  assert.ok(pixels.some((value, index) => index % 4 === 0 && pixels[index + 2]! > value + 30), "blue chart columns remain visible");
  assert.ok(pdf.extractText().includes("SERIES marker"));
});
for (const mode of ["budget", "cancel"] as const) it(`preserves source and existing PDF on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel background conversion");
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/deck.pptx", original); await writeFuseFile(fs, "/deck.pdf", previous);
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(failure); }},
      stdout: {async write() {}}, stderr: {async write() { assert.fail("unexpected diagnostic"); }}
    }), error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), original);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
  } finally { await fs.destroy(); }
});

for (const fill of [solid("NOTRGB"), solid("A01414", '<a:alpha val="100001"/>')])
it("rejects malformed background colors atomically", async () => {
  const input = deck(fill), previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/deck.pptx", input); await writeFuseFile(fs, "/deck.pdf", previous);
  try {
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
  } finally { await fs.destroy(); }
});
