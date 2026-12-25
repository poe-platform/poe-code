import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const edges = ["top", "left", "bottom", "right", "insideH", "insideV"];
const green = edges.map(edge => `<w:${edge} w:val="single" w:sz="24" w:color="008000"/>`).join("");
// Geometry controls need the same text size with and without a table style.
const paragraph = (text: string) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
function document(borders: string | undefined, rows = 2, header = false, styleBorders?: string, defaultStyle = false) {
  return createStoredZipArchive({
    ...(styleBorders === undefined ? {} : {"word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:styleId="Base"><w:tblPr><w:tblBorders>${styleBorders}</w:tblBorders></w:tblPr></w:style><w:style w:type="table" w:styleId="Bordered"${defaultStyle ? ' w:default="1"' : ""}><w:basedOn w:val="Base"/></w:style></w:styles>`)}),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr>${styleBorders === undefined || defaultStyle ? "" : '<w:tblStyle w:val="Bordered"/>'}${borders === undefined ? "" : `<w:tblBorders>${borders}</w:tblBorders>`}</w:tblPr>${Array.from({length: rows}, (_, i) => `<w:tr><w:trPr><w:trHeight w:val="440" w:hRule="exact"/>${header && i === 0 ? "<w:tblHeader/>" : ""}</w:trPr><w:tc>${paragraph(`Left${i}`)}</w:tc><w:tc>${paragraph(`Right${i}`)}</w:tc></w:tr>`).join("")}</w:tbl>${paragraph("After")}<w:sectPr><w:pgMar w:left="1080" w:right="1080" w:top="1220" w:bottom="1080"/></w:sectPr></w:body></w:document>`)});
}

for (const mode of ["sync", "bytes", "file", "soffice", "libreoffice"] as const) {
  const top = 731;
  async function convert(input: Uint8Array) {
    const previous = new TextEncoder().encode("existing PDF"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "bytes" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await (mode === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const output = mode === "sync" || mode === "bytes" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
    assert.deepEqual(files.get("/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    if (result.exitCode) assert.deepEqual(output, previous);
    await fs.destroy();
    return {output, exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr};
  }

  it(`preserves direct table border paint and single shared boundaries (${mode})`, async () => {
    let textGeometry: unknown;
    for (const borders of [green, undefined, "", edges.map(edge => `<w:${edge} w:val="nil"/>`).join(""), edges.map(edge => `<w:${edge} w:val="none"/>`).join("")]) {
      const result = await convert(document(borders));
      assert.equal(result.exitCode, 0, result.stderr);
      const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      assert.equal(page.glyphs.map(g => g.unicode).join(""), "Left0Right0Left1Right1After");
      const geometry = page.glyphs.map((g, index) => [g.unicode,
        g.matrix.map((value, coordinate) => index < "Left0Right0Left1Right1".length && borders === green ? value + (coordinate === 4 ? -1.5 : coordinate === 5 ? 3 : 0) : value), g.fontSize]);
      if (textGeometry) assert.deepEqual(geometry, textGeometry); else textGeometry = geometry;
      const strokes = page.paths.filter(path => path.strokeColor);
      if (borders === green) {
        assert.equal(strokes.length, 9, "three horizontal lines and six vertical row segments; no duplicate shared edges");
        assert.equal(new Set(strokes.map(path => JSON.stringify(path.segments))).size, strokes.length);
        const lines = strokes.map(path => path.segments.slice(-2));
        assert.deepEqual(lines, [
          [{kind: "move", x: 54, y: top - 1.5}, {kind: "line", x: 561, y: top - 1.5}],
          ...[55.5, 307.5, 559.5].map(x => [{kind: "move", x, y: top - (x === 307.5 ? 3 : 0)}, {kind: "line", x, y: top - 22}]),
          [{kind: "move", x: 57, y: top - 23.5}, {kind: "line", x: 558, y: top - 23.5}],
          [{kind: "move", x: 54, y: top - 45.5}, {kind: "line", x: 561, y: top - 45.5}],
          ...[55.5, 307.5, 559.5].map(x => [{kind: "move", x, y: top - 22}, {kind: "line", x, y: top - 44 - (x === 307.5 ? 0 : 3)}])
        ]);
        for (const path of strokes) {
          assert.equal(path.strokeWidth, 3);
          assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(c => Math.round(c * 255)), [0, 128, 0]);
        }
      } else assert.equal(strokes.length, 0, "omitted and empty/none/nil borders have no paint");
    }
  });

  if (mode === "sync" || mode === "soffice")
  it(`preserves inherited table grid paint (${mode})`, async () => {
    const direct = await convert(document(green));
    for (const defaultStyle of [false, true]) {
      const inherited = await convert(document(undefined, 2, false, green, defaultStyle));
      assert.equal(inherited.exitCode, 0, inherited.stderr);
      assert.deepEqual(PdfDocument.load(inherited.output).getPage(0).evaluateDisplayList(),
        PdfDocument.load(direct.output).getPage(0).evaluateDisplayList());
    }
  });

  if (mode === "sync" || mode === "soffice")
  it(`matches the recorded unstyled DOCX border states (${mode})`, async () => {
    let plain: ReturnType<ReturnType<ReturnType<typeof PdfDocument.load>["getPage"]>["evaluateDisplayList"]> | undefined;
    for (const state of ["omitted", "nil", "single"]) {
      const result = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-table-border-default/docx-table-border-default-${state}.docx`, import.meta.url))));
      assert.equal(result.exitCode, 0, result.stderr);
      const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      const strokes = page.paths.filter(path => path.strokeColor);
      assert.equal(strokes.length, state === "single" ? 5 : 0);
      if (state === "omitted") plain = page;
      if (state === "nil") assert.deepEqual(page, plain!);
      if (state === "single") {
        assert.equal(page.glyphs.map(g => g.unicode).join(""), plain!.glyphs.map(g => g.unicode).join(""));
        assert.ok(strokes.every(path => path.strokeWidth === 1 && path.strokeColor?.r === 0 && path.strokeColor.g === 0 && path.strokeColor.b === 0));
      }
    }
  });

  if (mode === "sync" || mode === "soffice")
  it(`keeps each outer and inside edge independent (${mode})`, async () => {
    for (const [index, edge] of edges.entries()) {
      const result = await convert(document(`<w:${edge} w:val="single" w:sz="${8 * (index + 1)}" w:color="FF0000"/>`));
      assert.equal(result.exitCode, 0, result.stderr);
      const paths = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().paths.filter(path => path.strokeColor);
      assert.equal(paths.length, ["left", "right", "insideV"].includes(edge!) ? 2 : 1, edge);
      assert.ok(paths.every(path => path.strokeWidth === index + 1 && path.strokeColor?.r === 1 && path.strokeColor.g === 0));
      if (["top", "insideH", "bottom"].includes(edge!)) {
        const boundary = top - (edge === "top" ? 0 : edge === "insideH" ? 22 : 44);
        assert.ok(paths[0]!.segments.every(segment => !("y" in segment) || segment.y === boundary - (index + 1) / 2));
      }
    }
  });

  if (mode === "sync" || mode === "soffice")
  it(`keeps explicit absent edges with visible paint and inherited style borders (${mode})`, async () => {
    for (const absent of ["nil", "none"]) {
      const borders = edges.map(edge => `<w:${edge} w:val="${absent}"/>`).join("");
      const plain = await convert(document(borders));
      assert.equal(plain.exitCode, 0, plain.stderr);
      const geometry = PdfDocument.load(plain.output).getPage(0).evaluateDisplayList().glyphs;
      for (const visible of [false, true]) {
        const direct = visible ? edges.map(edge => edge === "top"
          ? '<w:top w:val="single" w:sz="24" w:color="008000"/>'
          : `<w:${edge} w:val="${absent}"/>`).join("") : borders;
        const result = await convert(document(direct, 2, false, green));
        assert.equal(result.exitCode, 0, result.stderr);
        const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
        assert.deepEqual(page.glyphs.map((glyph, index) => [glyph.unicode, glyph.fontSize, glyph.matrix.map((value, coordinate) => value + (visible && index < "Left0Right0".length && coordinate === 5 ? 3 : 0))]),
          geometry.map(glyph => [glyph.unicode, glyph.fontSize, glyph.matrix]), "only the first row reserves the visible top border");
        const strokes = page.paths.filter(path => path.strokeColor);
        assert.equal(strokes.length, visible ? 1 : 0, "absent edges suppress inherited paint and the default grid");
        if (visible) {
          assert.deepEqual(strokes[0]!.segments.slice(-2), [{kind: "move", x: 54, y: top - 1.5}, {kind: "line", x: 558, y: top - 1.5}]);
          assert.equal(strokes[0]!.strokeWidth, 3);
          assert.deepEqual([strokes[0]!.strokeColor!.r, strokes[0]!.strokeColor!.g, strokes[0]!.strokeColor!.b].map(c => Math.round(c * 255)), [0, 128, 0]);
        }
      }
    }
  });

  it(`rejects malformed and unsupported border paint atomically (${mode})`, async () => {
    for (const attributes of ['w:val="single" w:sz="0"', 'w:val="single" w:sz="97"', 'w:val="single" w:sz="3.5"', 'w:val="single" w:color="GG0000"', 'w:val="wave"']) {
      const result = await convert(document(`<w:top ${attributes}/>`));
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("DOCX table border"), result.stderr);
    }
  });

  if (mode === "sync" || mode === "soffice")
  it(`preserves table border paint over page breaks and repeated headers (${mode})`, async () => {
    const result = await convert(document(green, 35, true));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    for (let index = 0; index < pdf.pageCount; index++) {
      const display = pdf.getPage(index).evaluateDisplayList();
      assert.ok(display.glyphs.map(g => g.unicode).join("").startsWith("Left0Right0"));
      const strokes = display.paths.filter(path => path.strokeColor);
      assert.ok(strokes.length > 0);
      assert.ok(strokes.every(path => path.strokeWidth === 3 && Math.round((path.strokeColor?.g ?? 0) * 255) === 128));
      const horizontal = strokes.filter(path => {
        const [start, end] = path.segments.slice(-2);
        return start && end && "y" in start && "y" in end && start.y === end.y;
      });
      assert.ok(horizontal.length > 1);
      horizontal.forEach((path, boundary) => {
        const start = path.segments.at(-2)!;
        assert.ok("y" in start);
        assert.equal(start.y, top - boundary * 22 - 1.5, "page and repeated-header boundaries keep the half-width offset");
      });
    }
  });
}

for (const failure of ["cancel", "input limit", "output limit"] as const) it(`preserves bordered table input and output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(green), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel table border publication");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  await fs.destroy();
});
