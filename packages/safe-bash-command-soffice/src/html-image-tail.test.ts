import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Original inputs and compact geometry from LibreOfficeDev 24.8.8.0.0 WASM,
// @matbee/libreoffice-converter 2.7.2 (b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
const cases: {name: string; html: string; baselines: Record<string, number>;
  images: {bbox: number[]; width: number; height: number}[]}[] = JSON.parse(
  readFileSync(new URL("./fixtures/html-image-tail.json", import.meta.url), "utf8"));

// One bare image has the same row height as two joined images of equal height.
for (const name of ["joined-bare-0", "joined-bare-1"]) {
  const original = cases.find(value => value.name === name)!;
  const start = original.html.indexOf("<img"), end = original.html.indexOf(">", start) + 1;
  cases.push({...original, name: name.replace("joined", "single"),
    html: original.html.slice(0, start) + original.html.slice(end), images: original.images.slice(0, 1)});
}

for (const route of ["command", "file", "sync"] as const) for (const expected of cases) {
  it(`measures terminal HTML cell image spacing: ${expected.name} (${route})`, async () => {
    const input = new TextEncoder().encode(expected.html), fs = createMemoryFuseFileSystem();
    const files = new Map([["/doc.html", input]]);
    try {
      await writeFuseFile(fs, "/doc.html", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.html"];
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "file"
        ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(route === "sync" ? files.get("/doc.html") : await readFuseFile(fs, "/doc.html"), input);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, 1);
      const {images, glyphs} = pdf.getPage(0).evaluateDisplayList();
      const source = parseHtmlBlocks(expected.html, true)[0]!.cellStyles![0]![0]!.filter(style => style.image);
      assert.equal(images.length, expected.images.length);
      for (const [index, image] of images.entries()) {
        const reference = expected.images[index]!;
        assert.deepEqual([image.width, image.height], [reference.width, reference.height]);
        assert.deepEqual(image.decodedRgba, decodePngImage(source[index]!.image!.bytes).data);
        const bbox = [image.matrix[4], 792 - image.matrix[5] - image.matrix[3], image.matrix[4] + image.matrix[0], 792 - image.matrix[5]];
        for (const [axis, value] of bbox.entries()) assert.ok(Math.abs(value - reference.bbox[axis]!) < 0.11,
          `image ${index} bbox: ${bbox}, expected ${reference.bbox}`);
      }
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), Object.keys(expected.baselines).join(""));
      for (const [text, baseline] of Object.entries(expected.baselines)) {
        const actual = 792 - glyphs.find(glyph => glyph.unicode === text[0])!.baselineY;
        assert.ok(Math.abs(actual - baseline) < 0.11, `${text} baseline: ${actual}, expected ${baseline}`);
      }
    } finally {await fs.destroy();}
  });
}
