import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

// Recorded lossless LibreOfficeDev 24.8.8 (Matbee 2.7.2) RGB bars.
// The DOCX fixtures retain authored content, defaults, and the 80x40 RGBA picture;
// unused styles and metadata are removed from the two-page reference documents.
const samples = {
  plain: [[32, 64, 96], [64, 96, 128], [96, 128, 160], [128, 160, 192], [160, 192, 224], [192, 64, 32], [128, 128, 128], [0, 255, 0]],
  "combined-light": [[70,97,124],[97,124,152],[124,152,179],[152,179,206],[179,206,233],[206,97,70],[152,152,152],[43,255,43]],
  "combined-dark": [[0,25,63],[25,63,100],[63,100,138],[100,138,175],[138,175,213],[175,25,0],[100,100,100],[0,249,0]]
};

async function convert(input: Uint8Array) {
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  let stderr = "";
  try {
    await writeFuseFile(backing, "/source.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(backing, "/output/source.pdf"));
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["source.pdf"]);
    return pdf;
  } finally {await backing.destroy();}
}

for (const story of ["body", "header", "footer"]) it(`paints combined ${story} picture brightness and contrast through the public PDF command`, async () => {
  let plain: PdfDocument | undefined;
  for (const mode of ["plain", "combined-light", "combined-dark"] as const) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-combined-tone/${story}-${mode}.docx`, import.meta.url)));
    const pixels = decodePng(readZipArchiveEntries(input).get("word/media/image1.png")!).data;
    const pdf = await convert(input);
    if (mode === "plain") plain = pdf;
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList(), control = plain!.getPage(page).evaluateDisplayList();
      assert.deepEqual(display.glyphs, control.glyphs, `${mode}: text and layout`);
      assert.equal(display.images.length, story === "body" && page === 1 ? 0 : 1);
      for (const image of display.images) {
        assert.deepEqual([image.width, image.height], [80, 40]);
        assert.deepEqual(image.matrix, control.images[0]!.matrix, `${mode}: frame placement`);
        assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
        const rgba = image.decodedRgba!;
        assert.deepEqual(rgba.filter((_, i) => i % 4 === 3), pixels.filter((_, i) => i % 4 === 3), "exact alpha mask");
        assert.equal(rgba.filter((value, i) => i % 4 === 3 && value === 0).length, 800);
        for (let pixel = 0; pixel < 80 * 40; pixel++) {
          if (!pixels[pixel * 4 + 3]) continue;
          assert.deepEqual([...rgba.subarray(pixel * 4, pixel * 4 + 3)], samples[mode][Math.floor(pixel % 80 / 10)], `${mode}: pixel ${pixel}`);
        }
      }
    }
  }
});

it("keeps combined tone independent on header pictures sharing one bitmap", async () => {
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-pdf-combined-tone/header-combined-light.docx", import.meta.url))));
  const path = "word/audit-header.xml", xml = new TextDecoder().decode(parts.get(path));
  const drawing = xml.slice(xml.indexOf("<w:drawing>"), xml.indexOf("</w:drawing>") + "</w:drawing>".length);
  const light = '<a:lum bright="10000" contrast="-15000"/>';
  assert.ok(drawing.includes(light));
  const dark = drawing.replace(light, '<a:lum bright="-10000" contrast="15000"/>');
  parts.set(path, new TextEncoder().encode(xml.replace(drawing, drawing + dark + drawing.replace(light, ""))));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  for (let page = 0; page < pdf.pageCount; page++) {
    const images = pdf.getPage(page).evaluateDisplayList().images;
    assert.equal(images.length, 3);
    for (const [index, mode] of (["combined-light", "combined-dark", "plain"] as const).entries()) {
      const pixels = images[index]!.decodedRgba!;
      assert.deepEqual([...pixels.subarray(0, 3)], samples[mode][0]);
      assert.equal(pixels.filter((value, i) => i % 4 === 3 && value === 0).length, 800);
    }
  }
});
