import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

// Recorded LibreOffice 24.8 WASM input: 80x40 pixels; CSS and attribute
// 160x80px dimensions both display at 120x60pt, without changing the pixels.
const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAS0lEQVR4nO3PAQkAMAzAsO/+Pf8yBiUxUDrv7JizU74r1UWG6wzXGa4zXGe4znCd4TrDdYbrDNcZrjNcZ7jOcJ3hOsN1husM1xmu+7rzAk8kgAupAAAAAElFTkSuQmCC";
const picture = (attributes: string) => `<img src="data:image/png;base64,${png}" ${attributes}>`;

for (const [attributes, width, height] of [
  ["", 60, 30],
  ['width="160" height="80"', 120, 60],
  ['style="width:160px;height:80px"', 120, 60],
  ['width="40" height="20" style="width:160px;height:80px"', 120, 60],
  ['style="width:160px"', 120, 30],
  ['style="height:80px"', 60, 60],
  ['style="height:1in"', 60, 72],
  ['style="width:auto;height:72pt"', 60, 72],
  ['width="240" height="120" style="width:72pt;height:auto"', 72, 90],
  ['height="40" style="width:160px"', 120, 30],
  ['width="80" style="height:80px"', 60, 60],
  ['style="width:120pt;height:5pc"', 120, 60],
  ['style="width:2in;height:2.54cm"', 144, 72],
  ['style="width:50.8mm;height:72pt"', 144, 72],
] as const) it(`preserves CSS image dimensions and pixels in PDF (${attributes || "intrinsic"})`, async () => {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<p>Before</p>${picture(attributes)}<p>After</p>`);
  await writeFuseFile(fs, "/input.html", source);
  let stderr = "";
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 1);
  const image = display.images[0]!;
  assert.deepEqual([image.width, image.height], [80, 40]);
  assert.deepEqual(image.matrix.slice(0, 4), [width, 0, 0, height]);
  assert.deepEqual(image.decodedRgba, decodePngImage(new Uint8Array(Buffer.from(png, "base64"))).data);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
  assert.ok(display.glyphs[0]!.baselineY > image.matrix[5] + height);
  assert.ok(display.glyphs.find(glyph => glyph.unicode === "A")!.baselineY < image.matrix[5]);
});

it("honors valid CSS declarations and precedence without inheriting image dimensions", () => {
  for (const [style, width] of [
    ["WIDTH:/* comment */160PX", 120],
    ["width:80px;width:160px", 120],
    ["width:160px!important;width:80px", 120],
    ["width:80px!important;width:160px!important", 120],
    ["width:160px;width:-1px", 120],
    ["width:160px;width:1e999px", 120],
    ["width:160px;width:12px extra", 120],
    ["width:160px;width:2em", 120],
    ["width:160px;width:50%", 120],
    ["width:160px;width:0px", 120],
    ["width:160px;width:2147483647in", 120],
    ["width:bogus", 60],
  ] as const) {
    const block = parseHtmlBlocks(`<div style="width:240px;height:120px">${picture(`style="${style}"`)}</div>`, true)[0]!;
    assert.equal(block.kind, "paragraph");
    const image = block.styles?.[0]?.image;
    assert.ok(image, style);
    assert.deepEqual([image.width, image.height], [width, 30], style);
  }
});

it("applies CSS image sizing in table cells", () => {
  const table = parseHtmlBlocks(`<table><tr><td>${picture('style="width:160px;height:80px"')}</td></tr></table>`, true)[0]!;
  const image = table.cellParagraphs![0]![0]![0]!.image!;
  assert.deepEqual([image.width, image.height], [120, 60]);
});
