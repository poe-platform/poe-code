import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodePngImage } from "@poe-code/image-ast";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createLibreofficeCommand, createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const modes = ["sync", "async", "retained", "soffice", "libreoffice"] as const;
async function convert(input: Uint8Array, mode: typeof modes[number]) {
  const original = input.slice(), files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }};
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
    : mode === "retained" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
    : await (mode === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({
      command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout, stderr
    });
  assert.equal(result.exitCode, 0);
  const mapped = mode === "sync" || mode === "async";
  if ("stderr" in result) assert.equal(result.stderr, "");
  assert.deepEqual(mapped ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mapped ? ["doc.docx"] : ["doc.docx", "doc.pdf"]);
  return PdfDocument.load(mapped ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
}

// LibreOffice core page-background.docx, blob 8c1f2ebdb239a9514f5e8b62ef9126cb792a089a.
// The white control removes only w:background; native LibreOffice renders each
// page as 484,704 pixels of the expected RGB at 72 dpi.
for (const mode of modes)
for (const [name, color] of [["green", [146, 208, 80, 255]], ["white", [255, 255, 255, 255]]] as const)
// File SDK and alias share the command implementation; retain the green check.
if (name === "green" || (mode !== "retained" && mode !== "libreoffice"))
it(`preserves the blank Word ${name} page background (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/page-background/${name}.docx`, import.meta.url)));
  const pdf = await convert(input, mode);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  if (name === "green") assert.deepEqual(page.evaluateDisplayList().paths[0]!.segments,
    [{kind: "rect", x: -0.05, y: 0.05, width: 612, height: 792}]);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  assert.equal(raster.width * raster.height, 484704);
  assert.ok(raster.data.every((value, index) => value === color[index % 4]), `every pixel should be ${color}`);
});

for (const mode of ["sync", "soffice"] as const)
it(`paints backgrounds beneath borders, text and images on every Word page (${mode})`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const body = '<w:p><w:r><w:t>Visible text</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:extent cx="914400" cy="914400"/><a:blip r:embed="red"/></w:drawing></w:r></w:p>';
  const pdf = await convert(createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="w" xmlns:wp="wp" xmlns:a="a" xmlns:r="r"><w:background w:color="92d050"/><w:body>${body}<w:p><w:r><w:br w:type="page"/></w:r></w:p>${body}<w:sectPr><w:pgSz w:w="15840" w:h="12240"/><w:pgBorders w:offsetFrom="page"><w:top w:val="single" w:sz="24" w:space="24" w:color="0000FF"/></w:pgBorders></w:sectPr></w:body></w:document>`),
    "word/settings.xml": encode('<w:settings xmlns:w="w"><w:displayBackgroundShape/></w:settings>'),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="red" Target="media/red.png"/></Relationships>'),
    "word/media/red.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
  }), mode);
  assert.equal(pdf.pageCount, 2);
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.getPage(index);
    assert.equal(page.width, 792); assert.equal(page.height, 612);
    assert.deepEqual(page.evaluateDisplayList().paths[0]!.segments,
      [{kind: "rect", x: -0.05, y: 0.05, width: 792, height: 612}]);
    assert.ok(page.extractText().includes("Visible text"));
    assert.equal(page.evaluateDisplayList().images.length, 1);
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    let green = 0, red = 0, blue = 0, dark = 0;
    for (let offset = 0; offset < raster.data.length; offset += 4) {
      const r = raster.data[offset]!, g = raster.data[offset + 1]!, b = raster.data[offset + 2]!;
      if (r === 146 && g === 208 && b === 80) green++;
      if (r === 255 && g === 0 && b === 0) red++;
      if (r === 0 && g === 0 && b === 255) blue++;
      if (r < 80 && g < 80 && b < 80) dark++;
    }
    assert.ok(green > 470000); assert.ok(red >= 72 * 72 && red <= 73 * 73); assert.ok(dark > 0);
    // The isolated top border spans the body between the default 72pt margins.
    assert.equal(blue, (page.width - 2 * 72) * 3);
  }
});

for (const mode of ["budget", "cancel"] as const)
it(`preserves Word background source and existing output on ${mode}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/page-background/green.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel background conversion");
  const original = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", original);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {
    filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 100} : {},
    inputBudget: {check() { if (mode === "cancel") controller.abort(failure); }},
    stdout: {async write() {}}, stderr: {async write() { assert.fail("unexpected diagnostic"); }}
  }), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});

function displayBackgroundDocument(body: string, setting: string | undefined, fill = true) {
  const encode = (xml: string) => new TextEncoder().encode(xml);
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}">${fill ? '<w:background w:color="EEF4FF"/>' : ""}<w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgBorders w:offsetFrom="page"><w:top w:val="single" w:sz="8" w:space="24"/></w:pgBorders></w:sectPr></w:body></w:document>`),
    ...(setting === undefined ? {} : {"word/settings.xml": encode(`<w:settings xmlns:w="${namespace}"><w:zoom w:percent="100"/>${setting}</w:settings>`)})
  });
}
// Recorded LibreOffice WASM 2.7.2: absent/0 settings and missing fills stay
// white; 1 and an empty element paint EEF4FF for empty, hidden and visible bodies.
// The reference aligns the full-page fill one twip left and up. Foreground
// glyphs and borders keep their original coordinates.
for (const mode of ["soffice", "sync"] as const)
for (const content of ["empty", "hidden", "visible"] as const)
it(`honors the page background display setting for ${content} bodies (${mode})`, async () => {
  const body = content === "empty" ? "<w:p/>" : `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>${content === "hidden" ? "<w:vanish/>" : ""}<w:sz w:val="24"/></w:rPr><w:t>Visible</w:t></w:r></w:p>`;
  const control = (await convert(displayBackgroundDocument(body, "", false), mode)).getPage(0).evaluateDisplayList();
  assert.equal(control.glyphs.map(glyph => glyph.unicode).join(""), content === "visible" ? "Visible" : "");
  assert.equal(control.paths.length, 1, "top border remains visible");
  const settings = ["absent", "0", "1", "empty", ...(content === "visible" ? ["false", "off", "true", "on", "no-settings"] : [])];
  for (const setting of settings) {
    const enabled = ["1", "empty", "true", "on"].includes(setting);
    const element = setting === "no-settings" ? undefined : setting === "absent" ? "" : setting === "empty" ? "<w:displayBackgroundShape/>" : `<w:displayBackgroundShape w:val="${setting}"/>`;
    const pdf = await convert(displayBackgroundDocument(body, element), mode);
    assert.equal(pdf.pageCount, 1, setting);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792], setting);
    assert.deepEqual(page.glyphs, control.glyphs, `unchanged glyphs: ${setting}`);
    const fills = page.paths.filter(path => path.fillColor);
    assert.equal(fills.length, enabled ? 1 : 0, `background fill: ${setting}`);
    if (enabled) {
      assert.deepEqual([fills[0]!.fillColor!.r, fills[0]!.fillColor!.g, fills[0]!.fillColor!.b].map(channel => Math.round(channel * 255)), [238, 244, 255], setting);
      assert.deepEqual(fills[0]!.segments, [{kind: "rect", x: -0.05, y: 0.05, width: 612, height: 792}], setting);
    }
    assert.deepEqual(page.paths.filter(path => !path.fillColor), control.paths, `unchanged border: ${setting}`);
  }
  const noFill = await convert(displayBackgroundDocument(body, "<w:displayBackgroundShape/>", false), mode);
  assert.deepEqual(noFill.getPage(0).evaluateDisplayList(), control, "enabled setting needs a background color");
});

for (const mode of ["async", "retained"] as const)
it(`leaves an explicitly disabled page background white (${mode})`, async () => {
  const body = "<w:p><w:r><w:t>Visible</w:t></w:r></w:p>";
  const disabled = await convert(displayBackgroundDocument(body, '<w:displayBackgroundShape w:val="0"/>'), mode);
  const white = await convert(displayBackgroundDocument(body, "", false), mode);
  assert.deepEqual(disabled.getPage(0).evaluateDisplayList(), white.getPage(0).evaluateDisplayList());
});

// Recorded @matbee/libreoffice-converter 2.7.2 WASM output, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: unchanged MediaBox, with the
// full-page fill at (-0.05, +0.05) in PDF bottom-left coordinates.
for (const mode of ["soffice", "sync"] as const)
for (const [width, height] of [[612, 792], [792, 612], [360, 504]] as const)
it(`aligns Word page fills at ${width}x${height} (${mode})`, async () => {
  const encode = (xml: string) => new TextEncoder().encode(xml);
  for (const color of ["EEF4FF", "224488"]) for (const fill of [true, false]) {
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${fill ? `<w:background w:color="${color}"/>` : ""}<w:body><w:p/><w:sectPr><w:pgSz w:w="${width * 20}" w:h="${height * 20}"/></w:sectPr></w:body></w:document>`),
      "word/settings.xml": encode('<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:displayBackgroundShape w:val="1"/></w:settings>')
    });
    const pdf = await convert(input, mode);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [width, height]);
    assert.equal(page.glyphs.length, 0);
    assert.equal(page.paths.length, fill ? 1 : 0);
    if (fill) {
      assert.deepEqual(page.paths[0]!.segments, [{kind: "rect", x: -0.05, y: 0.05, width, height}]);
      const paint = page.paths[0]!.fillColor!;
      assert.deepEqual([paint.r, paint.g, paint.b].map(channel => Math.round(channel * 255)),
        [0, 2, 4].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16)));
    }
  }
});
