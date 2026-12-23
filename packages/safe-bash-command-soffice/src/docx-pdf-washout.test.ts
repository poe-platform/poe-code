import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";

// Recorded lossless LibreOfficeDev 24.8.8 (Matbee 2.7.2) RGB bars.
// The supplied DOCX fixtures retain their 80x40 RGBA picture and two pages;
// unused template styles are removed to keep the public-command checks small.
const samples = {
  plain: [[32, 64, 96], [64, 96, 128], [96, 128, 160], [128, 160, 192], [160, 192, 224], [192, 64, 32], [128, 128, 128], [0, 255, 0]],
  washout: [[226, 236, 246], [236, 246, 255], [246, 255, 255], [255, 255, 255], [255, 255, 255], [255, 236, 226], [255, 255, 255], [216, 255, 216]]
};

for (const story of ["body", "header", "footer"]) it(`paints authored ${story} picture washout through the public PDF command`, async () => {
  let plain: PdfDocument | undefined;
  for (const mode of ["plain", "washout"] as const) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-washout/${story}-${mode}.docx`, import.meta.url)));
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
      assert.equal(stderr, "");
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

for (const failure of ["storage", "cancellation"] as const)
it(`keeps washout output atomic on ${failure}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-pdf-washout/header-washout.docx", import.meta.url)));
  const previous = new TextEncoder().encode("existing PDF"), backing = createMemoryFuseFileSystem();
  const controller = new AbortController(), scratch = new Set<unknown>();
  let publishing = false, stderr = "";
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      publishing = true;
      if (failure === "storage") throw new Error("washout publication failed");
      controller.abort();
      controller.signal.throwIfAborted();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.pdf", previous);
    const operation = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/source.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    await assert.rejects(async () => operation, failure === "cancellation" ? {name: "AbortError"} : {message: "washout publication failed"});
    assert.equal(stderr, "");
    assert.ok(publishing);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
