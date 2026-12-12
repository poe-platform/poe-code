import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odp-background/${name}`, import.meta.url)));
async function convert(input: Uint8Array, range?: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", range ? `pdf:impress_pdf_Export:${JSON.stringify({PageRange: {type: "string", value: range}})}` : "pdf", "/input.odp"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function check(pdf: PdfDocument, colors: number[][], sizes: number[][], markers: string[]) {
  assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), sizes);
  assert.deepEqual(pdf.getPages().map(page => page.evaluateDisplayList().glyphs.map(g => g.unicode).join("")), markers);
  for (const [index, page] of pdf.getPages().entries()) {
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    for (const pixel of [0, raster.width - 1, (raster.height - 1) * raster.width, raster.width * raster.height - 1])
      assert.deepEqual([...raster.data.slice(pixel * 4, pixel * 4 + 3)], colors[index]);
    assert.ok(raster.data.some((value, offset) => offset % 4 === 0 && value < 100 && raster.data[offset + 1]! < 100 && raster.data[offset + 2]! < 100), "text remains visible over background");
  }
}
it("matches the solid slide background in the LibreOffice WASM reference", async () => {
  for (const pdf of [PdfDocument.load(fixture("wasm.pdf")), await convert(fixture("background.odp"))])
    check(pdf, [[255, 255, 0]], [[720, 540]], ["SLIDE 1 marker"]);
  check(await convert(fixture("control.odp")), [[255, 255, 255]], [[720, 540]], ["SLIDE 1 marker"]);
});
const encode = (text: string) => new TextEncoder().encode(text);
const input = () => createStoredZipArchive({
  "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:fo="fo"><office:styles><style:style style:name="Base" style:family="drawing-page"><style:drawing-page-properties draw:fill="solid" draw:fill-color="#ffff00"/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Wide"><style:page-layout-properties fo:page-width="720pt" fo:page-height="540pt"/></style:page-layout><style:page-layout style:name="Small"><style:page-layout-properties fo:page-width="400pt" fo:page-height="300pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="A" style:page-layout-name="Wide"/><style:master-page style:name="B" style:page-layout-name="Small"/></office:master-styles></office:document-styles>`),
  "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text"><office:automatic-styles><style:style style:name="Yellow" style:family="drawing-page" style:parent-style-name="Base"/><style:style style:name="Blue" style:family="drawing-page" style:parent-style-name="Base"><style:drawing-page-properties draw:fill-color="#0080ff"/></style:style><style:style style:name="None" style:family="drawing-page" style:parent-style-name="Base"><style:drawing-page-properties draw:fill="none"/></style:style></office:automatic-styles><office:body><office:presentation>${["Yellow", "Blue", "None", undefined].map((style, i) => `<draw:page draw:master-page-name="${i === 1 ? "B" : "A"}"${style ? ` draw:style-name="${style}"` : ""}><draw:frame svg:x="20pt" svg:y="20pt" svg:width="250pt" svg:height="100pt"><draw:text-box><text:p>Slide ${i + 1}</text:p><text:p>Content</text:p></draw:text-box></draw:frame></draw:page>`).join("")}</office:presentation></office:body></office:document-content>`)
});
it("keeps inherited slide fills separate, respects none and absent styles, and preserves master dimensions", async () => {
  check(await convert(input()), [[255,255,0], [0,128,255], [255,255,255], [255,255,255]], [[720,540], [400,300], [720,540], [720,540]], ["Slide 1Content", "Slide 2Content", "Slide 3Content", "Slide 4Content"]);
});
it("keeps the selected slide's background when exporting a page range", async () => {
  check(await convert(input(), "2"), [[0,128,255]], [[400,300]], ["Slide 2Content"]);
});

for (const mode of ["cancel", "budget"] as const) it(`keeps background conversion atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = fixture("background.odp"), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  try {
    await writeFuseFile(fs, "/input.odp", source); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
