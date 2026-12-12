import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8.0.0 controls from converter 2.7.2.
for (const shape of ["arc-solid", "arc-dash", "section-solid", "section-dash", "ellipse"]) {
  it(`preserves recorded ${shape} cap states, geometry and raster endpoints`, async () => {
    const rasters: ReturnType<typeof decodePngImage>[] = [];
    const references = [];
    const paths = [];
    for (const [cap, name] of ["butt", "round", "square"].entries()) {
      const base = shape === "ellipse" ? `odp-cap-curves-ellipse-${name}` : `odp-curve-interaction-${shape}-${name}`;
      const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-ellipse-cap/${base}.odp`, import.meta.url))));
      const reference = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/odp-ellipse-cap/${base}-wasm.pdf`, import.meta.url))));
      const page = pdf.getPage(0);
      const strokes = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
      assert.equal(strokes.length, 1);
      assert.equal(strokes[0]!.lineCap ?? 0, cap);
      assert.equal(reference.getPage(0).evaluateDisplayList().paths.find(path => path.strokeColor)!.lineCap ?? 0, cap);
      assert.ok(pdf.extractText().includes("marker"));
      paths.push(strokes[0]!);
      rasters.push(decodePngImage(page.renderToPng({scale: 4})));
      references.push(decodePngImage(reference.getPage(0).renderToPng({scale: 4})));
    }
    for (let cap = 1; cap < 3; cap++) {
      assert.deepEqual(paths[cap]!.segments, paths[0]!.segments);
      assert.equal(paths[cap]!.strokeWidth, paths[0]!.strokeWidth);
      assert.deepEqual(paths[cap]!.dashArray, paths[0]!.dashArray);
      // Compare only cap-added pixels, isolating cap geometry from curve/dash rounding.
      const added = (images: typeof rasters) => {
        const mask = new Set<number>();
        const blue = (data: Uint8Array, i: number) => data[i]! < 100 && data[i + 1]! < 100 && data[i + 2]! > 200;
        for (let i = 0; i < images[0]!.data.length; i += 4)
          if (blue(images[cap]!.data, i) && !blue(images[0]!.data, i)) mask.add(i / 4);
        return mask;
      };
      const actual = added(rasters), expected = added(references);
      if (shape === "section-solid") {
        assert.equal(actual.size, 0);
        assert.equal(expected.size, 0);
      } else {
        assert.ok(actual.size > 0);
        assert.ok(expected.size > 0);
        const width = rasters[0]!.width;
        for (const [a, b] of [[actual, expected], [expected, actual]]) {
          let unmatched = 0;
          for (const pixel of a!) {
            let nearby = false;
            for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++)
              nearby ||= b!.has(pixel + dy * width + dx);
            if (!nearby) unmatched++;
          }
          assert.ok(unmatched < a!.size * 0.05, `${shape} cap ${cap}: ${unmatched}/${a!.size} unmatched cap pixels`);
        }
      }
    }
  });
}

for (const kind of ["full", "arc", "section", "cut"])
for (const stroke of ["solid", "dash"]) it(`inherits and resets adjacent ${stroke} ${kind} caps`, async () => {
  const pdf = await convert(createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles><draw:stroke-dash draw:name="Dash" draw:dots1="1" draw:dots1-length="8pt" draw:distance="8pt"/><style:default-style style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="${stroke}" draw:stroke-dash="Dash" svg:stroke-width="6pt" svg:stroke-color="#0000ff" svg:stroke-linecap="round"/></style:default-style><style:style style:name="Parent" style:family="graphic"/></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles>${["Child", "butt", "square"].map(name => `<style:style style:name="${name}" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties ${name === "Child" ? "" : `svg:stroke-linecap="${name}"`}/></style:style>`).join("")}</office:automatic-styles><office:body><office:presentation><draw:page>${["Child", "butt", "square", "Child"].map((name, i) => `<draw:ellipse draw:style-name="${name}" draw:kind="${kind}" draw:start-angle="0" draw:end-angle="90" svg:x="40pt" svg:y="${40 + i * 90}pt" svg:width="80pt" svg:height="40pt"/>`).join("")}</draw:page></office:presentation></office:body></office:document-content>`)
  }));
  const paths = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.deepEqual(paths.map(path => path.lineCap ?? 0), [1, 0, 2, 1]);
  for (const path of paths) {
    assert.equal(path.strokeWidth, 6);
    assert.deepEqual(path.dashArray ?? [], stroke === "dash" ? [8, 8] : []);
  }
});
