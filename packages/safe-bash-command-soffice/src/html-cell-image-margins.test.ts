import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAS0lEQVR4nO3PAQkAMAzAsO/+Pf8yBiUxUDrv7JizU74r1UWG6wzXGa4zXGe4znCd4TrDdYbrDNcZrjNcZ7jOcJ3hOsN1husM1xmu+7rzAk8kgAupAAAAAElFTkSuQmCC";
// Recorded LibreOffice 24.8.8.0 WASM (@matbee/libreoffice-converter 2.7.2)
// deltas against margin:0: image x/top, table width, following baseline.
const cases = [
  ["", 0, 0, 0, 0],
  ["margin-top:12pt", 0, 12, 0, 12],
  ["margin-bottom:12pt", 0, 0, 0, 12],
  ["margin-left:12pt", 12, 0, 12, 0],
  ["margin-right:12pt", 0, 0, 12, 0],
  ["margin:3pt 6pt 9pt 12pt", 12, 3, 18, 12]
] as const;

for (const route of ["command", "sync"] as const)
for (const shape of ["only", "mixed", "inline", "fixed"] as const)
it(`retains HTML cell image margins and occupied space: ${shape} (${route})`, async () => {
  const convert = async (css: string) => {
    const image = `<img src="data:image/png;base64,${png}" style="${css}">`;
    const cell = shape === "mixed" ? `<p>Cell</p><p>${image}</p><p>Tail</p>` : shape === "inline" ? `Cell ${image} Tail` : image;
    const html = `<html><body style="font-family:Arial;font-size:12pt"><p>Before</p><table border="1" cellpadding="0"${shape === "fixed" ? ' width="300"' : ""}><tr><td>${cell}</td>${shape === "mixed" ? "<td>Z</td>" : ""}</tr></table><p>After</p></body></html>`;
    const input = new TextEncoder().encode(html), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.html", input]]);
    try {
      await writeFuseFile(fs, "/doc.html", input);
      const args = ["--headless", "--convert-to", "pdf", "/doc.html"];
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(route === "sync" ? files.get("/doc.html") : await readFuseFile(fs, "/doc.html"), input);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), shape === "mixed" ? "BeforeCellTailZAfter" : shape === "inline" ? "BeforeCellTailAfter" : "BeforeAfter");
      assert.equal(parseHtmlBlocks(html, true).filter(block => block.kind === "table").length, 1);
      assert.equal(display.images.length, 1);
      const picture = display.images[0]!;
      assert.deepEqual([picture.width, picture.height], [80, 40]);
      assert.deepEqual(picture.matrix.slice(0, 4), [60, 0, 0, 30]);
      assert.deepEqual(picture.decodedRgba, decodePngImage(Buffer.from(png, "base64")).data);
      const points = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
      assert.ok(points.length > 0, "visible table borders");
      const width = Math.max(...points.map(point => point.x)) - Math.min(...points.map(point => point.x));
      const height = Math.max(...points.map(point => point.y)) - Math.min(...points.map(point => point.y));
      return {picture, width, height, glyphs: display.glyphs};
    } finally {await fs.destroy();}
  };
  const base = await convert("margin:0");
  for (const [css, left, top, width, height] of cases) {
    const spaced = await convert(css);
    const close = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) < 0.1, `${css || "omitted"} ${label}: ${actual}, expected ${expected}`);
    close(spaced.picture.matrix[4] - base.picture.matrix[4], left, "image x");
    close(base.picture.matrix[5] - spaced.picture.matrix[5], top, "image top");
    close(spaced.width - base.width, shape === "fixed" ? 0 : width, "table width");
    close(spaced.height - base.height, height, "table height");
    for (const letter of ["B", "A", ...(shape === "mixed" ? ["C", "T", "Z"] : [])]) {
      const original = base.glyphs.find(glyph => glyph.unicode === letter)!;
      const glyph = spaced.glyphs.find(glyph => glyph.unicode === letter)!;
      close(original.baselineY - glyph.baselineY, letter === "A" || letter === "T" ? height : letter === "Z" ? height / 2 : 0, `${letter} baseline`);
      close(glyph.matrix[4] - original.matrix[4], letter === "Z" ? width : 0, `${letter} x`);
    }
  }
});
