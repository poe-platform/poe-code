import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Original HTML bytes and compact horizontal geometry recorded with
// @matbee/libreoffice-converter@2.7.2, LibreOfficeDev 24.8.8.0.0 WASM.
// Space-wrapped vertical spacing and middle-aligned neighbor baselines are
// independent of the minimum width of an unbroken image sequence.
const cases: {name: string; html: string; imageX: number[]; neighborX: number | null}[] = JSON.parse(
  readFileSync(new URL("./fixtures/html-joined-image-minimum.json", import.meta.url), "utf8"));

async function convert(html: string, route: "command" | "file" | "sync") {
  const input = new TextEncoder().encode(html), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.html", input]]);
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
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

for (const route of ["command", "file", "sync"] as const) {
  for (const expected of cases) it(`sizes joined HTML cell images at real break opportunities: ${expected.name} (${route})`, async () => {
    const {images, glyphs} = await convert(expected.html, route);
    const source = parseHtmlBlocks(expected.html, true)[0]!.cellParagraphs![0]![0]![0]!.styles.filter(style => style.image);
    assert.equal(images.length, 3);
    for (const [index, image] of images.entries()) {
      const original = source[index]!.image!;
      assert.deepEqual([image.width, image.height], [40, 20]);
      assert.deepEqual(image.matrix.slice(0, 4), [[15, 0, 0, 15], [30, 0, 0, 30], [22.5, 0, 0, 15]][index]);
      assert.deepEqual(image.decodedRgba, decodePngImage(original.bytes).data);
      assert.ok(Math.abs(image.matrix[4] - expected.imageX[index]!) < 0.1, `image ${index} x: ${image.matrix[4]} vs ${expected.imageX[index]}`);
    }
    const stacked = expected.name.startsWith("break-") || expected.name.startsWith("spaces-width60-");
    if (stacked) {
      assert.ok(images[0]!.matrix[5] > images[1]!.matrix[5]);
      assert.ok(images[1]!.matrix[5] > images[2]!.matrix[5]);
    } else assert.equal(new Set(images.map(image => image.matrix[5])).size, 1, "one unbroken image line");
    assert.equal(glyphs.map(glyph => glyph.unicode).join("").trim(), expected.neighborX === null ? "" : "Z");
    if (expected.neighborX !== null) assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === "Z")!.matrix[4] - expected.neighborX) < 0.12, `neighbor x: ${glyphs.find(glyph => glyph.unicode === "Z")!.matrix[4]} vs ${expected.neighborX}`);
  });

  it(`includes text touching both ends of an image sequence in its minimum (${route})`, async () => {
    const html = cases.find(value => value.name === "joined-width60-neighbor1")!.html
      .replace("<td><img", "<td>A<img").replace("</td>", "B</td>");
    const {images, glyphs} = await convert(html, route);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABZ");
    const [before, after, neighbor] = glyphs;
    assert.equal(before!.baselineY, after!.baselineY);
    assert.ok(images.every(image => image.matrix[5] === before!.baselineY));
    assert.ok(before!.matrix[4] < images[0]!.matrix[4]);
    assert.equal(after!.matrix[4], images[2]!.matrix[4] + images[2]!.matrix[0]);
    assert.ok(neighbor!.matrix[4] > after!.bbox[2]);
  });
}
