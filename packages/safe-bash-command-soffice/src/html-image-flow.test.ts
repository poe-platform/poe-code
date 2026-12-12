import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0 output via @matbee/libreoffice-converter 2.7.2.
const cases: {name: string; html: string; before: number; after: number; image: number[]}[] = JSON.parse(
  readFileSync(new URL("./fixtures/html-image-flow.json", import.meta.url), "utf8"));
for (const expected of cases) it(`preserves following paragraph flow after an HTML image: ${expected.name}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(expected.html);
  await writeFuseFile(fs, "/doc.html", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "/doc.html"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
  assert.equal(pdf.pageCount, 1);
  const {glyphs, images} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "BeforeAfter");
  assert.equal(images.length, 1);
  const image = images[0]!;
  assert.deepEqual([image.width, image.height], [80, 40]);
  const rgb = image.decodedRgba!.filter((_, index) => index % 4 !== 3);
  assert.equal(createHash("sha256").update(rgb).digest("hex"), "f9b0bff18a179001745ce8525348cb135c0cdda71ba939dd58afc6b376cf1642");
  const geometry = [image.matrix[4], 792 - image.matrix[5] - image.matrix[3], image.matrix[0], image.matrix[3]];
  for (const [index, value] of geometry.entries()) assert.ok(Math.abs(value - expected.image[index]!) < 0.11, `image geometry: ${geometry}`);
  for (const [letter, baseline] of [["B", expected.before], ["A", expected.after]] as const) {
    const actual = 792 - glyphs.find(glyph => glyph.unicode === letter)!.baselineY;
    assert.ok(Math.abs(actual - baseline) < 0.11, `${letter} baseline: ${actual}, expected ${baseline}`);
  }
});
