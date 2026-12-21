import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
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
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function fixture(kind: string, family: string, size: number, variant: string, wrapping = false) {
  const underline = '<w:u w:val="double"/>';
  const properties = variant === "direct" ? underline : variant === "single" ? '<w:u w:val="single"/>' : variant === "plain" ? "" : '<w:rStyle w:val="Target"/>' + (variant === "reset" ? '<w:u w:val="none"/>' : "");
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/><w:color w:val="0000FF"/>${properties}</w:rPr><w:t>HH</w:t><w:tab/><w:t xml:space="preserve">${wrapping ? "HH words ".repeat(20) : "HH"}</w:t></w:r><w:r><w:t>Plain</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${underline}</w:rPr></w:style><w:style w:type="character" w:styleId="Target"><w:name w:val="Target"/><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
const layout = (pdf: PdfDocument) => pdf.getPage(0).evaluateDisplayList().glyphs.map(({unicode, matrix, advanceWidth, fontSize, fontName}) => ({unicode, matrix: matrix.map(value => Math.round(value * 1000) / 1000), advanceWidth: Math.round(advanceWidth * 1000) / 1000, fontSize, fontName}));

// Recorded Writer WASM font-derived double stroke offsets and widths.
for (const [family, size, offsets, width] of [
  ["Arial", 12, [0.9, 2.2], 0.4], ["Arial", 24, [1.8, 4.2], 0.8],
  ["Courier New", 12, [1.4, 2.9], 0.5], ["Courier New", 24, [2.6, 5.9], 1.1],
  ["Times New Roman", 12, [1, 2.3], 0.4], ["Times New Roman", 24, [1.9, 4.3], 0.8]
] as const) for (const route of ["sync", "command"] as const) for (const kind of ["footnote", "endnote"])
it(`${kind} double underline follows ${family} ${size}pt metrics, styles, tabs and wrapping (${route})`, async () => {
  const control = await convert(fixture(kind, family, size, "plain", true), route);
  // Font metrics vary across every sample; inheritance/reset behavior is shared.
  for (const variant of ["direct", "inherited", "reset", "single"].filter(variant => variant === "direct" || family === "Arial" && size === 12)) {
    const pdf = await convert(fixture(kind, family, size, variant, true), route);
    assert.deepEqual(layout(pdf), layout(control));
    const page = pdf.getPage(0).evaluateDisplayList();
    const blue = page.glyphs.filter(g => g.color.b === 1);
    assert.ok(new Set(blue.map(g => g.baselineY)).size > 1);
    for (const glyph of page.glyphs.filter(g => g.unicode.trim())) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = page.paths.filter(path => {
        const [a, b] = path.segments;
        return a?.kind === "move" && b?.kind === "line" && a.x < middle && b.x > middle && a.y === b.y && a.y < glyph.baselineY && a.y > glyph.baselineY - size / 2;
      });
      const expected = glyph.color.b !== 1 || variant === "reset" ? 0 : variant === "single" ? 1 : 2;
      assert.equal(strokes.length, expected, `${variant}: ${glyph.unicode}`);
      if (expected === 2) {
        assert.deepEqual(strokes.map(path => Math.round((glyph.baselineY - (path.segments[0] as {y: number}).y) * 1000) / 1000), offsets);
        for (const path of strokes) assert.equal(path.strokeWidth, width);
      }
    }
    // The tab between the first HH and the next HH is painted continuously.
    const middle = (blue[1]!.matrix[4] + blue[1]!.advanceWidth + blue[2]!.matrix[4]) / 2;
    const tabs = page.paths.filter(path => {
      const [a, b] = path.segments;
      return a?.kind === "move" && b?.kind === "line" && a.x < middle && b.x > middle && a.y < blue[0]!.baselineY && a.y > blue[0]!.baselineY - size / 2;
    });
    assert.equal(tabs.length, variant === "reset" ? 0 : variant === "single" ? 1 : 2);
  }
});

for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"].filter(kind => route === "command" || route === "sync" || kind === (route === "file" ? "footnote" : "endnote")))
it(`exports supplied ${kind} double underline through ${route}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-double-underline/note-underlines-next-${kind}-double.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  const reference = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/docx-note-double-underline/${kind}-wasm.pdf`, import.meta.url))));
  const control = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-note-double-underline/note-underlines-next-${kind}-single.docx`, import.meta.url))), route);
  assert.deepEqual(layout(pdf), layout(control), "double underline preserves every glyph from the single control");
  const strokes = (document: PdfDocument) => {
    const page = document.getPage(0).evaluateDisplayList();
    const text = page.glyphs.map(g => g.unicode).join("");
    const marker = page.glyphs.slice(text.indexOf("HH HH"), text.indexOf("HH HH") + 5);
    assert.equal(marker.map(g => g.unicode).join(""), "HH HH");
    return marker.map(glyph => {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      return page.paths.filter(path => {
        const [a, b] = path.segments;
        return a?.kind === "move" && b?.kind === "line" && a.y === b.y && a.x < middle && b.x > middle && a.y < glyph.baselineY && a.y > glyph.baselineY - 4;
      }).map(path => ({offset: Math.round((glyph.baselineY - (path.segments[0] as {y: number}).y) * 1000) / 1000, width: path.strokeWidth}));
    });
  };
  assert.ok(strokes(pdf).every(lines => lines.length === 2));
  assert.deepEqual(strokes(pdf), strokes(reference));
});

for (const kind of ["footnote", "endnote"])
for (const failure of ["output limit", "cancellation"] as const)
it(`${kind} double underline preserves source and existing output on ${failure}`, async () => {
  const input = fixture(kind, "Arial", 12, "direct"), original = input.slice();
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const operation = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(async () => operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
