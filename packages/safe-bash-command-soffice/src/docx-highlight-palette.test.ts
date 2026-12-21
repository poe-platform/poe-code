import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument, type PdfEvaluatedPath} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${body}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`)});
const rgb = (color: string) => [0, 2, 4].map(offset => parseInt(color.slice(offset, offset + 2), 16));
function bounds(path: PdfEvaluatedPath) {
  const points = path.segments.flatMap(segment => segment.kind === "rect" ? [[segment.x, segment.y], [segment.x + segment.width, segment.y + segment.height]]
    : segment.kind === "move" || segment.kind === "line" ? [[segment.x, segment.y]] : []);
  return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, gitHead
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: identical text origins and
// [90, 72, 139.35, 85.75] top-origin portion bounds for every named color.
const cases = [
  ["black", "000000"], ["blue", "0000FF"], ["cyan", "00FFFF"], ["green", "00FF00"],
  ["magenta", "FF00FF"], ["red", "FF0000"], ["yellow", "FFFF00"], ["white", "FFFFFF"],
  ["darkBlue", "000080"], ["darkCyan", "008080"], ["darkGreen", "008000"], ["darkMagenta", "800080"],
  ["darkRed", "800000"], ["darkYellow", "808000"], ["darkGray", "808080"], ["lightGray", "C0C0C0"],
  ["none", undefined], [undefined, undefined], ["blue", "0000FF", "FFFFFF"], ["yellow", "FFFF00", "FF0000"]
] as const;

for (const route of ["sync", "file", "async", "command"] as const) {
  async function convert(input: Uint8Array, format = "pdf") {
    const original = input.slice(), files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.docx", input);
      const args = ["--headless", "--convert-to", format, "/doc.docx"];
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(files.get("/doc.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
      return route === "file" || route === "command" ? await readFuseFile(fs, `/doc.${format}`) : files.get(`/doc.${format}`)!;
    } finally {await fs.destroy();}
  }

  for (const [name, background, foreground] of cases) it(`paints body highlight ${name}/${foreground ?? "default text"} (${route})`, async () => {
    const properties = (name === undefined ? "" : `<w:highlight w:val="${name}"/>`) + (foreground ? `<w:color w:val="${foreground}"/>` : "");
    const pdf = PdfDocument.load(await convert(document(run("Mix Ab12", properties))));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Mix Ab12");
    const origins = [90.1, 100.096, 102.76, 108.76, 111.436, 119.428, 126.1, 132.772];
    for (const [index, glyph] of display.glyphs.entries()) {
      assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255)), rgb(foreground ?? "000000"));
      assert.equal(glyph.fontSize, 12);
      assert.ok(Math.abs(glyph.matrix[4] - origins[index]!) < 0.11);
      assert.ok(Math.abs(glyph.baselineY - (792 - 83.25)) < 0.01);
    }
    const fills = display.paths.filter(path => path.fillColor);
    assert.equal(fills.length, background ? 1 : 0);
    if (background) {
      const fill = fills[0]!;
      assert.deepEqual([fill.fillColor!.r, fill.fillColor!.g, fill.fillColor!.b].map(channel => Math.round(channel * 255)), rgb(background));
      const expected = [90, 792 - 85.75, 139.35, 792 - 72];
      for (const [index, edge] of bounds(fill).entries()) assert.ok(Math.abs(edge - expected[index]!) < 0.11);
    }
  });

  if (route === "sync" || route === "file") {
    it(`keeps colored wrapping, spaces, none and neighboring runs separate (${route})`, async () => {
      const target = "Target words ".repeat(12).trim();
      const body = run("Before ") + run(target, '<w:highlight w:val="darkBlue"/><w:color w:val="FFFFFF"/>')
        + run(" None", '<w:highlight w:val="none"/>') + run(" After");
      const display = PdfDocument.load(await convert(document(body))).getPage(0).evaluateDisplayList();
      const fills = display.paths.filter(path => path.fillColor);
      assert.ok(new Set(fills.map(path => bounds(path)[1])).size > 1);
      const rectangles = fills.map(path => {
        assert.deepEqual([path.fillColor!.r, path.fillColor!.g, path.fillColor!.b].map(c => Math.round(c * 255)), [0, 0, 128]);
        return bounds(path);
      });
      assert.equal(display.glyphs.map(g => g.unicode).join("").split(" ").join(""), `Before${target.split(" ").join("")}NoneAfter`);
      for (const glyph of display.glyphs) {
        const x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY + 4;
        assert.equal(rectangles.some(r => x > r[0]! && x < r[2]! && y > r[1]! && y < r[3]!), glyph.color.r === 1);
      }
    });

    it(`keeps colored highlights alongside stored run properties and PAGE fields (${route})`, async () => {
      for (const extra of ['<w:bdr w:val="single" w:sz="4" w:color="000000"/>', '<w:rFonts w:cs="Arial"/><w:szCs w:val="24"/>', "page"]) {
        const properties = '<w:highlight w:val="darkCyan"/>' + (extra === "page" ? "" : extra);
        const body = extra === "page" ? `<w:fldSimple w:instr="PAGE">${run("9", properties)}</w:fldSimple>` : run("Mix Ab12", properties);
        const display = PdfDocument.load(await convert(document(body))).getPage(0).evaluateDisplayList();
        assert.equal(display.glyphs.map(g => g.unicode).join(""), extra === "page" ? "1" : "Mix Ab12");
        const fills = display.paths.filter(path => path.fillColor);
        const rectangles = fills.map(fill => {
          assert.deepEqual([fill.fillColor!.r, fill.fillColor!.g, fill.fillColor!.b].map(c => Math.round(c * 255)), [0, 128, 128]);
          return bounds(fill);
        });
        for (const glyph of display.glyphs) {
          const x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY + 4;
          assert.ok(rectangles.some(r => x > r[0]! && x < r[2]! && y > r[1]! && y < r[3]!));
        }
      }
    });

    if (route === "file") it(`accepts the body palette when reading DOCX for ODT (${route})`, async () => {
      const body = cases.map(([name]) => run("Mix Ab12", name === undefined ? "" : `<w:highlight w:val="${name}"/>`)).join("");
      assert.ok((await convert(document(body), "odt")).length > 0);
    });
  }
}
