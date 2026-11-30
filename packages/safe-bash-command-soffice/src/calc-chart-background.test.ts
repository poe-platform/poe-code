import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createStoredZipArchive, runSofficeCli } from "./index.js";

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';

async function convert(paint: string, hatch = "", common = false, legendPaint = "") {
  const style = `<style:style style:name="canvas" style:family="chart"><style:graphic-properties ${paint}/></style:style><style:style style:name="legend" style:family="chart"><style:graphic-properties ${legendPaint}/></style:style>`;
  const xml = {
    mimetype: "application/vnd.oasis.opendocument.spreadsheet",
    "styles.xml": `<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.5in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="page"/></office:master-styles></office:document-styles>`,
    "content.xml": `<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="sheet" style:family="table" style:master-page-name="Default"/></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data" table:style-name="sheet"><table:shapes><draw:frame svg:x="0pt" svg:y="680pt" svg:width="120pt" svg:height="80pt"><draw:object xlink:href="./Object 1"/></draw:frame></table:shapes><table:table-row><table:table-cell office:value-type="float" office:value="1"/></table:table-row><table:table-row><table:table-cell office:value-type="float" office:value="3"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`,
    "Object 1/styles.xml": `<office:document-styles ${namespaces}><office:styles>${common ? style : ""}${hatch}</office:styles></office:document-styles>`,
    "Object 1/content.xml": `<office:document-content ${namespaces}><office:automatic-styles>${common ? "" : style}</office:automatic-styles><office:body><office:chart><chart:chart chart:class="chart:circle" chart:style-name="canvas"><chart:plot-area svg:x="30pt" svg:y="20pt" svg:width="40pt" svg:height="40pt"><chart:series chart:values-cell-range-address="Data.A1:Data.A2"/></chart:plot-area><chart:legend chart:style-name="legend" svg:x="90pt" svg:y="50pt"/></chart:chart></office:chart></office:body></office:document-content>`
  };
  const files = new Map([["/chart.ods", createStoredZipArchive(Object.fromEntries(Object.entries(xml).map(([path, value]) => [path, new TextEncoder().encode(value)])))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/chart.ods"], files);
  return { result, bytes: files.get("/chart.pdf") };
}

for (const common of [false, true]) it(`resolves the chart canvas solid fill from ${common ? "common" : "automatic"} styles across pages`, async () => {
  const { result, bytes } = await convert('draw:fill="solid" draw:fill-color="#ff00ff"', "", common);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(bytes!);
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const image = pdf.getPage(page).evaluateDisplayList().images[0]!;
    assert.deepEqual([...image.decodedRgba!.slice(0, 4)], [255, 0, 255, 255]);
    const raster = decodePngImage(pdf.renderPageToPng(page, { scale: 1 }));
    let magenta = 0;
    for (let i = 0; i < raster.data.length; i += 4) if (raster.data[i] === 255 && raster.data[i + 1] === 0 && raster.data[i + 2] === 255) magenta++;
    assert.ok(magenta > 1000, `visible chart background on page ${page + 1}`);
  }
});

for (const rotation of [0, 450, 900]) it(`paints hatch lines at ${rotation / 10} degrees with declared perpendicular spacing`, async () => {
  const { result, bytes } = await convert('draw:fill="hatch" draw:fill-hatch-name="lines"', `<draw:hatch draw:name="lines" draw:style="single" draw:color="#000000" draw:distance="0.102cm" draw:rotation="${rotation}"/>`);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(bytes!);
  assert.equal(pdf.pageCount, 2);
  const image = pdf.getPage(0).evaluateDisplayList().images[0]!;
  const dark = (x: number, y: number) => image.decodedRgba![(y * image.width + x) * 4]! < 180;
  // The left strip contains only the background. Compare parallel and perpendicular samples.
  let darkCount = 0, aligned = 0;
  const starts: number[] = [];
  for (let i = 5; i < 45; i++) {
    const x = rotation === 900 ? i : 10, y = rotation === 900 ? 10 : i;
    if (dark(x, y)) {
      darkCount++;
      if (dark(x + (rotation === 900 ? 0 : 2), y - (rotation === 0 ? 0 : 2))) aligned++;
      if (!dark(rotation === 900 ? x - 1 : x, rotation === 900 ? y : y - 1)) starts.push(i);
    }
  }
  assert.ok(darkCount > 2 && darkCount < 20, 'hatch contains separated dark lines');
  assert.equal(aligned, darkCount, 'lines follow the declared angle');
  const spacing = 2 * 0.102 * 72 / 2.54 / (rotation === 450 ? Math.SQRT1_2 : 1);
  assert.ok(starts.length >= 3);
  for (let i = 1; i < starts.length; i++) assert.ok(Math.abs(starts[i]! - starts[i - 1]! - spacing) < 1);
  const colors = new Set<string>();
  for (let i = 0; i < image.decodedRgba!.length; i += 4) colors.add([...image.decodedRgba!.slice(i, i + 3)].join(','));
  assert.ok(colors.has('0,69,134') && colors.has('255,66,14'), 'opaque pie wedges and legend stay above the hatch');
});

for (const hatch of ['', '<draw:hatch draw:name="lines" draw:style="single" draw:color="#000000" draw:distance="0pt" draw:rotation="450"/>']) it('rejects missing or invalid hatch definitions instead of substituting white', async () => {
  const { result, bytes } = await convert('draw:fill="hatch" draw:fill-hatch-name="lines"', hatch);
  assert.notEqual(result.exitCode, 0);
  assert.equal(bytes, undefined);
});

for (const common of [false, true]) for (const background of ["solid", "hatch"]) it(`paints the ${common ? "common" : "automatic"} legend fill above the ${background} canvas on page two`, async () => {
  const { result, bytes } = await convert(`draw:fill="${background}" draw:fill-color="#ff00ff" draw:fill-hatch-name="lines"`,
    '<draw:hatch draw:name="lines" draw:style="single" draw:color="#000000" draw:distance="0.102cm" draw:rotation="450"/>',
    common, 'draw:fill="solid" draw:fill-color="#ffffff"');
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(bytes!);
  assert.equal(pdf.pageCount, 2);
  const page = pdf.getPage(1), image = page.evaluateDisplayList().images[0]!;
  const raster = decodePngImage(pdf.renderPageToPng(1, { scale: 2 }));
  // Sample the panel's left padding on the rendered second page, accounting
  // for the spreadsheet's cell inset and the chart's position across the break.
  const left = Math.round((image.matrix[4] + 88) * 2);
  const top = Math.round((page.getSize().height - image.matrix[5] - 80 + 52) * 2);
  for (let y = top; y < top + 6; y++) for (let x = left; x < left + 2; x++) {
    const offset = (y * raster.width + x) * 4;
    assert.deepEqual([...raster.data.slice(offset, offset + 4)], [255, 255, 255, 255], "white panel behind legend entries");
  }
  const pixel = (x: number, y: number) => [...image.decodedRgba!.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
  assert.deepEqual(pixel(184, 102), [0, 69, 134], "first legend swatch remains visible");
  assert.deepEqual(pixel(184, 126), [255, 66, 14], "last legend swatch remains visible");
  if (background === "solid") assert.deepEqual(pixel(172, 110), [255, 0, 255], "canvas outside the panel retains its fill");
});
