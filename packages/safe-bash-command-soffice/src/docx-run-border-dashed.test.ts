import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024});
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2.
const references = JSON.parse(await readFile(new URL("./fixtures/docx-run-border-dashed/wasm.json", import.meta.url), "utf8")) as {
  name: string; glyphs: {text: string; x: number; y: number; size: number; color: number[]}[];
  paths: {rect: number[]; width: number; color: number[]; items: [string, number[], number[]][]}[];
}[];
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references) {
  it(`preserves body run border ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-run-border-dashed/${reference.name}.docx`, import.meta.url)));
    const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    const bordered = reference.paths.length > 0;
    assert.equal(display.paths.length > 0, bordered, "authored border must paint");
    const glyphs = display.glyphs.filter(g => g.unicode.trim()), expected = reference.glyphs.filter(g => g.text.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const target = expected[index]!;
      assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3, `${index} ${target.text} x: ${glyph.matrix[4]} vs ${target.x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - target.y) < 0.06, `${index} ${target.text} y: ${792 - glyph.baselineY} vs ${target.y}`);
      assert.equal(glyph.fontSize, target.size);
      assert.deepEqual(glyph.color, {r: Math.round(target.color[0]! * 255) / 255, g: Math.round(target.color[1]! * 255) / 255, b: Math.round(target.color[2]! * 255) / 255});
    }
    if (bordered) {
      assert.equal(display.paths.length, reference.paths.length);
      const coordinates = display.paths.flatMap((path, index) => {
        const endpoints = path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
        const expectedEndpoints = reference.paths[index]!.items[0]!.slice(1) as number[][];
        endpoints.forEach((point, end) => point.forEach((value, axis) => assert.ok(Math.abs(value - expectedEndpoints[end]![axis]!) < 0.3, "border endpoints and dash direction match WASM")));
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
        assert.equal(path.strokeWidth, reference.paths[0]!.width);
        assert.deepEqual(path.dashArray, [8, 2.5]);
        assert.equal(path.lineCap ?? 0, 0);
        return path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
      });
      const actual = [Math.min(...coordinates.map(p => p[0]!)), Math.min(...coordinates.map(p => p[1]!)), Math.max(...coordinates.map(p => p[0]!)), Math.max(...coordinates.map(p => p[1]!))];
      const bounds = [Math.min(...reference.paths.map(p => p.rect[0]!)), Math.min(...reference.paths.map(p => p.rect[1]!)), Math.max(...reference.paths.map(p => p.rect[2]!)), Math.max(...reference.paths.map(p => p.rect[3]!))];
      actual.forEach((value, index) => assert.ok(Math.abs(value - bounds[index]!) < 0.3, `border bound ${index}: ${value} vs ${bounds[index]}`));
      assert.equal(display.paths.filter(path => {const [a, b] = path.segments; return a && b && "x" in a && "x" in b && a.x === b.x;}).length, reference.name.includes("wrap") ? 10 : 2, "joined borders have only exterior vertical edges");
    }
  });
}

const encode = (text: string) => new TextEncoder().encode(text);
const encodeXml = (text: string) => encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${text}</w:styles>`);
const blue = '<w:bdr w:val="dashed" w:sz="4" w:space="3" w:color="0000FF"/>';
function document(runs: string, styles = "", width = 432) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr>${runs}</w:p><w:sectPr><w:pgSz w:w="${(width + 180) * 20}" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encodeXml(styles)
  });
}
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
for (const route of ["command", "sync"] as const) {
  for (const source of ["defaults", "paragraph", "character"] as const) it(`inherits ${source} borders and resets them (${route})`, async () => {
    const styles = source === "defaults" ? `<w:docDefaults><w:rPrDefault><w:rPr>${blue}</w:rPr></w:rPrDefault></w:docDefaults>`
      : `<w:style w:type="${source}" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${blue}</w:rPr></w:style><w:style w:type="${source}" w:styleId="Body"><w:name w:val="Body"/><w:basedOn w:val="Base"/></w:style>`;
    const style = source === "character" ? '<w:rStyle w:val="Body"/>' : "";
    const pdf = await convert(document(run("A", style) + run("B", style + '<w:bdr w:val="none"/>') + run("C", style + '<w:bdr w:val="nil"/>'), styles), route);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.paths.length, 4);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABC");
  });

  it(`joins matching dashed runs but separates single borders (${route})`, async () => {
    const solid = '<w:bdr w:val="single" w:sz="4" w:space="3" w:color="0000FF"/>';
    const pdf = await convert(document(run("A", blue) + run("B", blue + '<w:color w:val="FF0000"/>') + run("C", solid)), route);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABC");
    assert.equal(display.paths.length, 8);
    assert.equal(display.paths.filter(path => path.dashArray?.length).length, 4);
  });
}
