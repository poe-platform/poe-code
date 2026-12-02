import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfPage } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli } from "./index.js";

for (const variant of ["ordinary", "wide", "none", "absent"]) it(`preserves ODS line marker shapes, dimensions and point positions (${variant})`, async t => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"';
  const shapes = ["square", "diamond", "arrow-down", "arrow-up"], colors = ["004586", "ff420e", "ffd320", "579d1c"];
  const encode = new TextEncoder();
  const source = createStoredZipArchive({
    mimetype: encode.encode("application/vnd.oasis.opendocument.spreadsheet"),
    "content.xml": encode.encode(`<office:document-content ${ns}><office:body><office:spreadsheet><table:table table:name="Data"><table:shapes><draw:frame svg:width="300pt" svg:height="180pt"><draw:object xlink:href="./Object 1"/></draw:frame></table:shapes>${[1, 2, 3, 4].map(value => `<table:table-row><table:table-cell office:value-type="float" office:value="${value}"/><table:table-cell office:value-type="float" office:value="${value + 1}"/></table:table-row>`).join("")}</table:table></office:spreadsheet></office:body></office:document-content>`),
    "Object 1/content.xml": encode.encode(`<office:document-content ${ns}><office:automatic-styles>${shapes.map((shape, i) => `<style:style style:name="s${i}" style:family="chart"><style:chart-properties ${variant === "absent" ? "" : `chart:symbol-type="${variant === "none" ? "none" : "named-symbol"}" chart:symbol-name="${shape}" chart:symbol-width="${variant === "wide" && i === 0 ? 1 : 0.25}cm" chart:symbol-height="0.25cm"`}/><style:graphic-properties svg:stroke-color="#${colors[i]}"/></style:style>`).join("")}</office:automatic-styles><office:body><office:chart><chart:chart chart:class="chart:line"><chart:plot-area svg:x="10pt" svg:y="10pt" svg:width="210pt" svg:height="150pt">${shapes.map((_, i) => `<chart:series chart:style-name="s${i}" chart:values-cell-range-address="Data.A${i + 1}:Data.B${i + 1}"/>`).join("")}</chart:plot-area><chart:legend svg:x="240pt" svg:y="30pt"/></chart:chart></office:chart></office:body></office:document-content>`)
  });
  const paths: Parameters<PdfPage["drawPath"]>[] = [], rects: Parameters<PdfPage["drawRect"]>[] = [];
  const drawPath = PdfPage.prototype.drawPath, drawRect = PdfPage.prototype.drawRect;
  t.mock.method(PdfPage.prototype, "drawPath", function (this: PdfPage, ...args: Parameters<typeof drawPath>) { paths.push(args); return drawPath.apply(this, args); });
  t.mock.method(PdfPage.prototype, "drawRect", function (this: PdfPage, ...args: Parameters<typeof drawRect>) { rects.push(args); return drawRect.apply(this, args); });
  const files = new Map([["/chart.ods", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/chart.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const lines = paths.filter(([segments, paint]) => segments.length === 2 && paint?.stroke && paint.stroke.r !== paint.stroke.g && "y" in segments[0]! && "y" in segments[1]! && segments[1].y !== segments[0].y);
  assert.equal(lines.length, 4, "all lines survive marker settings");
  for (const [i, hex] of colors.entries()) {
    const color = { r: Number.parseInt(hex.slice(0, 2), 16) / 255, g: Number.parseInt(hex.slice(2, 4), 16) / 255, b: Number.parseInt(hex.slice(4), 16) / 255 };
    const markers = i === 0 ? rects.filter(([rect]) => JSON.stringify(rect.fill) === JSON.stringify(color)).map(([rect]) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, width: rect.width, height: rect.height }))
      : paths.filter(([, paint]) => JSON.stringify(paint?.fill) === JSON.stringify(color)).map(([segments]) => {
        assert.equal(segments.length, i === 1 ? 5 : 4);
        const points = segments.map(point => { assert.ok(point.kind === "move" || point.kind === "line" || point.kind === "close"); return point; }).filter(point => point.kind !== "close");
        const xs = points.map(point => point.x), ys = points.map(point => point.y);
        if (i >= 2) assert.equal(points[0]!.y, i === 2 ? Math.min(...ys) : Math.max(...ys), "triangle points in the requested direction");
        return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
      });
    assert.equal(markers.length, variant === "none" || variant === "absent" ? 0 : 3, "two points and matching legend marker");
    for (const [j, marker] of markers.entries()) {
      assert.ok(Math.abs(marker.width - (variant === "wide" && i === 0 ? 1 : 0.25) * 72 / 2.54) < 1e-8);
      assert.ok(Math.abs(marker.height - 0.25 * 72 / 2.54) < 1e-8);
      if (j < 2) { const point = lines[i]![0][j]!; assert.ok(point.kind === "move" || point.kind === "line"); assert.ok(Math.abs(marker.x - point.x) < 1e-8 && Math.abs(marker.y - point.y) < 1e-8); }
    }
  }
});
