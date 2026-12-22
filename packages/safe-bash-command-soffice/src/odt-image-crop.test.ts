import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage, encodePngImage, readImageMetadata } from "@poe-code/image-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { odtImageCrop } from "./odt-image.js";
import reference from "./fixtures/odt-image-crop/reference.json" with { type: "json" };

async function convert(input: Uint8Array, mode: "command" | "sync") {
  const original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.odt"];
  if (mode === "sync") {
    const files = new Map([["/input.odt", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

const plainPng = new Uint8Array(readFileSync(new URL("./fixtures/odt-docx-inline-distances/odt-docx-picture-transforms-local-png-plain.odt", import.meta.url)));
const png = readZipArchiveEntries(plainPng).get("Pictures/picture.png")!;
const encode = (text: string) => new TextEncoder().encode(text);
function document(style: string, media = png, anchor = 'text:anchor-type="as-char"') {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink"><office:automatic-styles>${style}</office:automatic-styles><office:body><office:text><text:p>Before</text:p><text:p><draw:frame draw:style-name="Child" ${anchor} svg:width="72pt" svg:height="36pt"><draw:image xlink:href="Pictures/picture.png"/></draw:frame></text:p><text:p>After</text:p></office:text></office:body></office:document-content>`),
    "Pictures/picture.png": media
  });
}

for (const mode of ["command", "sync"] as const) it(`inherits cropping and uses physical resolution for standalone ODT frames (${mode})`, async () => {
  const media = encodePngImage({...decodePngImage(png), resolution: {x: 144, y: 144, unit: "inch"}});
  assert.equal(readImageMetadata(media).resolution?.unit, "meter");
  for (const anchor of ['text:anchor-type="as-char"', 'text:anchor-type="page" svg:x="90pt" svg:y="80pt"']) {
    for (const source of ["parent", "default", "reset"]) {
      const style = source === "parent"
        ? '<style:style style:name="Base" style:family="graphic"><style:graphic-properties fo:clip="rect(0pt, 0pt, 0pt, 3pt)"/></style:style><style:style style:name="Child" style:family="graphic" style:parent-style-name="Base"/>'
        : `<style:default-style style:family="graphic"><style:graphic-properties fo:clip="rect(0pt 0pt 0pt 3pt)"/></style:default-style><style:style style:name="Child" style:family="graphic">${source === "reset" ? '<style:graphic-properties fo:clip="auto"/>' : ""}</style:style>`;
      const pdf = await convert(document(style, media, anchor), mode);
      const display = pdf.getPage(0).evaluateDisplayList(), image = display.images[0]!;
      assert.ok(Math.abs(image.matrix[0]! - (source === "reset" ? 72 : 96)) < 0.01);
      assert.equal(image.matrix[3], 36);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
      if (source !== "reset") {
        assert.ok(Math.abs(image.clipRect![2]! - image.clipRect![0]! - 72) < 0.00001);
        if (anchor.includes('"page"')) assert.deepEqual(image.clipRect, [90, pdf.getPage(0).height - 116, 162, pdf.getPage(0).height - 80]);
      }
    }
  }
});

it("normalizes ODF crop lengths against each physical resolution axis", () => {
  const clip = "rect(1.5pt, 3pt, 0.75pt, 1.5pt)";
  for (const resolution of [undefined, {x: 1, y: 1, unit: "unknown"}, {x: 96, y: 96, unit: "inch"}, {x: 96 / 2.54, y: 96 / 2.54, unit: "cm"}, {x: 96 / 0.0254, y: 96 / 0.0254, unit: "meter"}] as const) {
    const crop = odtImageCrop(clip, {width: 24, height: 12, ...(resolution ? {resolution} : {})})!;
    for (const [index, value] of crop.entries()) assert.ok(Math.abs(value - [100000 / 12, 100000 / 6, 100000 / 6, 100000 / 12][index]!) < 0.00001);
  }
  for (const edge of odtImageCrop("rect(1pt 1pt 1pt 1pt)", {width: 24, height: 12, resolution: {x: 72, y: 36, unit: "inch"}})!)
    assert.ok(Math.abs(edge - 100000 / 24) < 0.00001);
  assert.equal(odtImageCrop("auto", {width: 24, height: 12}), undefined);
  assert.equal(odtImageCrop("rect(0pt 0pt 0pt 0pt)", {width: 24, height: 12}), undefined);
  for (const clip of ["rect(1pt)", "circle(0pt 0pt 0pt 0pt)", "rect(NaNpt 0pt 0pt 0pt)", "rect(0pt 18pt 0pt 0pt)", "rect(9pt 0pt 0pt 0pt)"])
    assert.throws(() => odtImageCrop(clip, {width: 24, height: 12}));
});

it("keeps cropped ODT input and existing output intact on invalid crops, limits, and cancellation", async () => {
  for (const failure of ["invalid", "limit", "cancel"] as const) {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel cropped image");
    const input = document(`<style:style style:name="Child" style:family="graphic"><style:graphic-properties fo:clip="rect(0pt 0pt 0pt ${failure === "invalid" ? 18 : 3}pt)"/></style:style>`);
    const previous = encode("existing PDF");
    try {
      await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
      const conversion = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
        filesystem: {...fs, async publish(...args) {
          if (failure === "cancel") controller.abort(reason);
          return fs.publish!(...args);
        }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 10} : {},
        stdout: {async write() {}}, stderr: {async write() {}}
      });
      if (failure === "invalid") assert.equal((await conversion).exitCode, 1);
      else await assert.rejects(conversion, error => failure === "cancel" ? error === reason : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    } finally { await fs.destroy(); }
  }
});

for (const mode of ["command", "sync"] as const) for (const kind of ["png", "jpeg"]) {
  it(`fits the authored ODT source crop into the unchanged frame (${mode}, ${kind})`, async () => {
    const plain = new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-inline-distances/odt-docx-picture-transforms-local-${kind}-plain.odt`, import.meta.url)));
    const control = (await convert(plain, mode)).getPage(0).evaluateDisplayList();
    const base = control.images[0]!;
    for (const expected of reference.cases.filter(value => value.kind === kind)) {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-image-crop/${expected.file}`, import.meta.url)));
      assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
      const pdf = await convert(input, mode);
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.images.length, 1);
      const image = display.images[0]!;
      const matrix = [...image.matrix.slice(0, 4), image.matrix[4]! - base.matrix[4]!, image.matrix[5]! - base.matrix[5]!];
      // Writer rounds physical crop lengths and PDF placement to device units.
      for (const [index, value] of matrix.entries()) assert.ok(Math.abs(value - expected.matrix[index]!) < 0.15,
        `${expected.file}: matrix[${index}] ${value} != ${expected.matrix[index]}`);
      assert.deepEqual(image.clipRect, [base.matrix[4], base.matrix[5], base.matrix[4]! + 72, base.matrix[5]! + 36]);
      assert.deepEqual(image.decodedRgba, base.decodedRgba, "keep the source pixels intact");
      assert.deepEqual(display.glyphs, control.glyphs, "crop must not affect text layout or clipping");
      const page = pdf.getPage(0), raster = decodePngImage(page.renderToPng({scale: 1}));
      for (const sample of expected.samples) {
        const at = (Math.floor(page.height - base.matrix[5]! - 36 + sample.y) * raster.width + Math.floor(base.matrix[4]! + sample.x)) * 4;
        for (const [channel, value] of sample.rgb.entries()) assert.ok(Math.abs(raster.data[at + channel]! - value) <= 4,
          `${expected.file}: pixel ${sample.x},${sample.y}, channel ${channel}`);
      }
    }
  });
}
