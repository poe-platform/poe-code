import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

// Recorded lossless LibreOfficeDev 24.8.8 (Matbee 2.7.2) RGB bars.
// Audit DOCX fixtures retain their original document, story and image parts;
// unused styles and package metadata are omitted to keep conversion tests fast.
const samples = {
  plain: [[32, 64, 96], [64, 96, 128], [96, 128, 160], [128, 160, 192], [160, 192, 224], [192, 64, 32], [128, 128, 128], [0, 255, 0]],
  light: [[83, 115, 147], [115, 147, 179], [147, 179, 211], [179, 211, 243], [211, 243, 255], [243, 115, 83], [179, 179, 179], [51, 255, 51]],
  dark: [[0, 13, 45], [13, 45, 77], [45, 77, 109], [77, 109, 141], [109, 141, 173], [141, 13, 0], [77, 77, 77], [0, 204, 0]]
};

for (const story of ["body", "header", "footer"]) it(`paints signed ${story} picture brightness through the public PDF command`, async () => {
  let plain: PdfDocument | undefined;
  for (const mode of ["plain", "light", "dark"] as const) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-brightness/${story}-${mode}.docx`, import.meta.url)));
    const pixels = decodePng(readZipArchiveEntries(input).get("word/media/image1.png")!).data;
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
      assert.equal(scratch.size, 0);
      assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
      assert.deepEqual((await readFuseDirectory(backing, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["source.pdf"]);
    } finally {await backing.destroy();}
  }
});

it("keeps brightness per picture when a repeated header shares one image resource", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-pdf-brightness/header-light.docx", import.meta.url)));
  const entries = readZipArchiveEntries(input), path = "word/audit-header.xml";
  const xml = new TextDecoder().decode(entries.get(path));
  const drawing = xml.slice(xml.lastIndexOf("<w:r ", xml.indexOf("<w:drawing>")), xml.indexOf("</w:r>", xml.indexOf("</w:drawing>")) + "</w:r>".length);
  assert.ok(drawing.includes('bright="20000"'));
  entries.set(path, new TextEncoder().encode(xml.replace("</w:p>", ["0", "-20000"].map(value =>
    drawing.replace('bright="20000"', `bright="${value}"`)).join("") + "</w:p>")));
  const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < pdf.pageCount; page++) {
    const images = pdf.getPage(page).evaluateDisplayList().images;
    assert.equal(images.length, 3);
    assert.deepEqual(images.map(image => [...image.decodedRgba!.subarray(0, 3)]), [samples.light[0], samples.plain[0], samples.dark[0]]);
  }
});

for (const failure of ["invalid brightness", "output limit", "cancel publication"] as const)
it(`keeps adjusted PDF output atomic and releases storage on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>(), controller = new AbortController();
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-pdf-brightness/footer-light.docx", import.meta.url))));
  if (failure === "invalid brightness") entries.set("word/audit-footer.xml", new TextEncoder().encode(
    new TextDecoder().decode(entries.get("word/audit-footer.xml")).replace('bright="20000"', 'bright="100001"')));
  const input = createStoredZipArchive(Object.fromEntries(entries)), saved = new TextEncoder().encode("previous PDF"), cancelled = new Error("cancelled publication");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {controller.abort(cancelled); return backing.publish!(...args);}
  };
  let stderr = "";
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.pdf", saved);
    const pending = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 100}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/source.docx"]),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "invalid brightness") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(stderr.includes("Invalid DOCX picture brightness"), stderr);
    } else await assert.rejects(async () => await pending, error => failure === "output limit" ? error instanceof RangeError : error === cancelled);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
