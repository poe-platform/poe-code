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
function sample(raster: ReturnType<typeof decodePngImage>, x: number, y: number) {
  const offset = (Math.floor(y * 4) * raster.width + Math.floor(x * 4)) * 4;
  return [...raster.data.subarray(offset, offset + 3)];
}
// Recorded actual LibreOffice WASM 24.8.8.0.0 PDFs from
// @matbee/libreoffice-converter 2.7.2 (wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
for (const [name, caps] of [
  ["odp-dash-adjacent-butt", [0, 0, 0]],
  ["odp-dash-adjacent-round", [1, 1, 1]],
  ["odp-dash-adjacent-square", [2, 2, 2]],
  ["odp-cap-control-inherited", [1, 1, 1]],
  ["odp-cap-control-reset", [1, 0, 1]]
] as const) it(`retains recorded line caps and every dash end: ${name}`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-line-cap/${name}.odp`, import.meta.url))));
  const reference = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/odp-line-cap/${name}-wasm.pdf`, import.meta.url))));
  const page = pdf.getPage(0), referencePage = reference.getPage(0);
  const lines = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  const referenceLines = referencePage.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map(path => path.lineCap ?? 0), caps);
  assert.deepEqual(referenceLines.map(path => path.lineCap ?? 0), caps);
  const raster = decodePngImage(page.renderToPng({scale: 4}));
  const referenceRaster = decodePngImage(referencePage.renderToPng({scale: 4}));
  for (const [index, y] of [72, 108, 144].entries()) {
    const line = lines[index]!, cap = caps[index]!;
    assert.deepEqual(line.segments, [{kind: "move", x: 72, y: 540 - y}, {kind: "line", x: 320, y: 540 - y}]);
    assert.equal(line.strokeWidth, 6);
    assert.deepEqual(line.strokeColor, {r: 0, g: 0, b: 1});
    assert.equal(line.strokeAlpha ?? 1, 1);
    assert.deepEqual(line.dashArray ?? [], index === 1 ? [] : [8, 8]);
    const points: [number, number, boolean][] = [
      [68, y, false], [71, y, cap !== 0], [73, y, true], [321, y, cap !== 0], [324, y, false],
      [69.25, y - 2.75, cap === 2]
    ];
    if (index !== 1) for (let start = 72; start <= 312; start += 16) {
      points.push([start - 1, y, cap !== 0], [start + 9, y, cap !== 0], [start + 12, y, false]);
    }
    for (const [x, sampleY, painted] of points) {
      const expected = painted ? [0, 0, 255] : [255, 255, 255];
      assert.deepEqual(sample(raster, x, sampleY), expected, `cap ${cap} at ${x},${sampleY}`);
      assert.deepEqual(sample(referenceRaster, x, sampleY), expected, `WASM cap ${cap} at ${x},${sampleY}`);
    }
  }
});

for (const [orientation, dx, dy] of [["horizontal", 48, 0], ["vertical", 0, 48], ["diagonal", 48, 36]] as const)
for (const stroke of ["solid", "dash"] as const) it(`inherits default caps and resets ${orientation} ${stroke} lines without altering geometry`, async () => {
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles><draw:stroke-dash draw:name="Dash" draw:dots1="1" draw:dots1-length="8pt" draw:distance="8pt"/><style:default-style style:family="graphic"><style:graphic-properties draw:stroke="${stroke}" draw:stroke-dash="Dash" svg:stroke-width="6pt" svg:stroke-color="#0000ff" svg:stroke-opacity="50%" svg:stroke-linecap="round"/></style:default-style><style:style style:name="Parent" style:family="graphic"/></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><style:style style:name="Child" style:family="graphic" style:parent-style-name="Parent"/><style:style style:name="Butt" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties svg:stroke-linecap="butt" svg:stroke-opacity="100%"/></style:style><style:style style:name="Square" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties svg:stroke-linecap="square"/></style:style><style:style style:name="Fill" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="none"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page>${["Child", "Butt", "Square", "Child"].map((name, i) => `<draw:line draw:style-name="${name}" svg:x1="60pt" svg:y1="${40 + i * 90}pt" svg:x2="${60 + dx}pt" svg:y2="${40 + i * 90 + dy}pt"/>`).join("")}<draw:rect draw:style-name="Fill" svg:x="60pt" svg:y="400pt" svg:width="40pt" svg:height="20pt"/></draw:page></office:presentation></office:body></office:document-content>`)
  });
  const page = (await convert(input)).getPage(0), lines = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.deepEqual(lines.map(line => line.lineCap ?? 0), [1, 0, 2, 1]);
  const raster = decodePngImage(page.renderToPng({scale: 4})), length = Math.hypot(dx, dy);
  for (const [i, line] of lines.entries()) {
    const y = 40 + i * 90, blue = i === 1 ? [0, 0, 255] : [128, 128, 255];
    assert.deepEqual(line.segments, [{kind: "move", x: 60, y: page.height - y}, {kind: "line", x: 60 + dx, y: page.height - y - dy}]);
    assert.equal(line.strokeWidth, 6);
    assert.deepEqual(line.strokeColor, {r: 0, g: 0, b: 1});
    assert.equal(line.strokeAlpha ?? 1, i === 1 ? 1 : 0.5);
    assert.deepEqual(line.dashArray ?? [], stroke === "dash" ? [8, 8] : []);
    for (const distance of [-4, -1, 4, 9, 12]) {
      const painted = distance === -4 ? false : distance === -1 ? i !== 1 : distance === 4 || stroke === "solid" || distance === 9 && i !== 1;
      assert.deepEqual(sample(raster, 60 + distance * dx / length, y + distance * dy / length), painted ? blue : [255, 255, 255], `line ${i}, distance ${distance}`);
    }
  }
  assert.deepEqual(sample(raster, 70, 410), [255, 0, 0]);
});
