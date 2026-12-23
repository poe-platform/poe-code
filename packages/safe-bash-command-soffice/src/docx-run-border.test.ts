import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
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
const references = JSON.parse(await readFile(new URL("./fixtures/docx-run-border/wasm.json", import.meta.url), "utf8")) as {
  name: string; glyphs: {text: string; x: number; y: number; size: number; color: number[]}[];
  paths: {rect: number[]; width: number; color: number[]}[];
}[];
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references.filter(value => route === "command" || route === "sync" || value.name === "run-border-next-size12-pad3" || value.name === "border-tracking-return-40")) {
  it(`preserves body run border ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-run-border/${reference.name}.docx`, import.meta.url)));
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
      const coordinates = display.paths.flatMap(path => {
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
        assert.equal(path.strokeWidth, reference.paths[0]!.width);
        return path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
      });
      const actual = [Math.min(...coordinates.map(p => p[0]!)), Math.min(...coordinates.map(p => p[1]!)), Math.max(...coordinates.map(p => p[0]!)), Math.max(...coordinates.map(p => p[1]!))];
      const bounds = [Math.min(...reference.paths.map(p => p.rect[0]!)), Math.min(...reference.paths.map(p => p.rect[1]!)), Math.max(...reference.paths.map(p => p.rect[2]!)), Math.max(...reference.paths.map(p => p.rect[3]!))];
      actual.forEach((value, index) => assert.ok(Math.abs(value - bounds[index]!) < 0.3, `border bound ${index}: ${value} vs ${bounds[index]}`));
      assert.equal(display.paths.filter(path => {const [a, b] = path.segments; return a && b && "x" in a && "x" in b && a.x === b.x;}).length, reference.name.includes("wrap") ? 10 : 2, "joined borders have only exterior vertical edges");
    }
  });
}
for (const failure of ["output limit", "cancellation"] as const) it(`keeps bordered source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-run-border/run-border-next-size12-pad3.docx", import.meta.url))), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: {...fs, async publish(...args) {if (failure === "cancellation") controller.abort(); return fs.publish!(...args);}}, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});


const encodeXml = (text: string) => encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${text}</w:styles>`);
const blue = '<w:bdr w:val="single" w:sz="4" w:space="3" w:color="0000FF"/>';
function document(runs: string, styles = "", width = 432) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr>${runs}</w:p><w:sectPr><w:pgSz w:w="${(width + 180) * 20}" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encodeXml(styles)
  });
}
// These fixtures exercise the ordinary run renderer; pair-kerning shaping has separate coverage.
const run = (text: string, properties = "") => `<w:r><w:rPr><w:kern w:val="0"/><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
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
  it(`reserves both edges when a bordered word wraps (${route})`, async () => {
    const pdf = await convert(document(run("H".repeat(20), blue), "", 45), route);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(new Set(display.glyphs.map(g => g.baselineY)).size, 5);
    assert.equal(display.paths.length, 20);
    for (const path of display.paths) for (const segment of path.segments) if ("x" in segment) assert.ok(segment.x <= 135, "right border stays inside the text width");
  });
  it(`keeps run shading and highlight with a border (${route})`, async () => {
    const pdf = await convert(document(run("A", blue + '<w:shd w:val="clear" w:fill="00FF00"/>') + run("B", blue + '<w:shd w:val="clear" w:fill="00FF00"/><w:highlight w:val="yellow"/>')), route);
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    assert.equal(paths.filter(p => p.strokeColor).length, 4);
    assert.deepEqual(paths.filter(p => p.fillColor).map(p => p.fillColor), [{r: 0, g: 1, b: 0}, {r: 1, g: 1, b: 0}]);
  });
}

for (const route of ["command", "sync"] as const)
for (const properties of ["", '<w:w w:val="50"/>', '<w:vertAlign w:val="superscript"/>']) {
  it(`excludes only the final tracking increment from joined borders ${properties} (${route})`, async () => {
    const displays = [];
    for (const spacing of [0, 40]) {
      const border = blue + properties + `<w:spacing w:val="${spacing}"/>`;
      const pdf = await convert(document(run("HH", border + '<w:color w:val="FF0000"/>') + run("HH", border) + run("After")), route);
      displays.push(pdf.getPage(0).evaluateDisplayList());
    }
    const [plain, tracked] = displays;
    assert.equal(tracked!.paths.length, 4, "adjacent colors share one border");
    const right = (display: typeof plain) => Math.max(...display!.paths.flatMap(path => path.segments.flatMap(segment => "x" in segment ? [segment.x] : [])));
    assert.ok(Math.abs(right(tracked) - right(plain) - 6) < 0.1, "border adds three inter-glyph increments");
    const after = (display: typeof plain) => display!.glyphs.find(glyph => glyph.unicode === "A")!.matrix[4];
    assert.ok(Math.abs(after(tracked) - after(plain) - 8) < 0.1, "following text keeps all four cursor increments");
    assert.deepEqual(tracked!.glyphs.map(g => [g.unicode, g.fontSize, g.color, g.baselineY]), plain!.glyphs.map(g => [g.unicode, g.fontSize, g.color, g.baselineY]));
  });
}
