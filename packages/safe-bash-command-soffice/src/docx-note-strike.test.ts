import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const style = (id: string, properties: string, base = "", type = "character") => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", properties: string, definitions = "", paragraph = "", text = "MARKER", width = 12240) {
  const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/>';
  definitions = definitions.includes("<w:docDefaults>") ? definitions.replace("<w:rPr>", `<w:rPr>${font}`)
    : `<w:docDefaults><w:rPrDefault><w:rPr>${font}</w:rPr></w:rPrDefault></w:docDefaults>${definitions}`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/></w:r>${run("Before")}${run(text, '<w:color w:val="FF0000"/>' + properties)}${run("After")}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}">${definitions}</w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}
async function convert(input: Uint8Array, mode: "command" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
  const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

const glyphLayout = (glyphs: Awaited<ReturnType<typeof convert>>["glyphs"]) => glyphs.map(({unicode, matrix, advanceWidth, fontSize, fontName, color}) => ({unicode, matrix: matrix.map(value => Math.round(value * 1000) / 1000), advanceWidth: Math.round(advanceWidth * 1000) / 1000, fontSize, fontName, color}));

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const) {
  it(`${kind} retains inherited strike on exactly its note runs (${mode})`, async t => {
    const control = await convert(fixture(kind, ""), mode);
    for (const [name, definitions, paragraph, properties, surrounding, target] of [
      ["plain", "", "", "", false, false],
      ["direct strike", "", "", '<w:strike w:val="1"/>', false, true],
      ["direct off", "", "", '<w:strike w:val="0"/>', false, false],
      ["implicit strike", "", "", '<w:strike/>', false, true],
      ["paragraph basedOn", style("Base", "<w:strike/>", "", "paragraph") + style("Note", "", "Base", "paragraph"), '<w:pStyle w:val="Note"/>', "", true, true],
      ["character basedOn", style("Base", "<w:strike/>") + style("Target", "", "Base"), "", '<w:rStyle w:val="Target"/>', false, true],
      ["paragraph reset", style("Note", "<w:strike/>", "", "paragraph"), '<w:pStyle w:val="Note"/>', '<w:strike w:val="0"/>', true, false],
      ["character reset", style("Target", "<w:strike/>"), "", '<w:rStyle w:val="Target"/><w:strike w:val="false"/>', false, false],
      ["repeated style strike", style("Base", "<w:strike/>") + style("Target", "<w:strike/>", "Base"), "", '<w:rStyle w:val="Target"/>', false, true],
      ["document defaults reset", '<w:docDefaults><w:rPrDefault><w:rPr><w:strike/></w:rPr></w:rPrDefault></w:docDefaults>', "", '<w:strike w:val="off"/>', true, false]
    ] as const) await t.test(`${kind} retains ${name} on exactly its note runs (${mode})`, async () => {
      const page = await convert(fixture(kind, properties, definitions, paragraph), mode);
      assert.deepEqual(glyphLayout(page.glyphs), glyphLayout(control.glyphs), "strike does not change text, font, advance or note layout");
      const text = page.glyphs.map(glyph => glyph.unicode).join("");
      const before = text.indexOf("Before"), marker = text.indexOf("MARKER"), after = text.indexOf("After");
      assert.ok(before > 0 && marker > before && after > marker, text);
      for (const [index, glyph] of page.glyphs.entries()) {
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = page.paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
            && start.y === end.y && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
        });
        // Document defaults also apply to body text and its reference, but
        // generated note labels select strike from their dedicated style.
        const expected = index >= marker && index < after ? target : surrounding && index !== before - 1 && (name === "document defaults reset" || index >= before);
        assert.equal(strokes.length, Number(expected), `strike coverage for ${index}: ${glyph.unicode}`);
      }
      if (target && !surrounding) {
        const path = page.paths.find(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].x - page.glyphs[marker]!.matrix[4] + 0.1) < 0.002)!;
        assert.ok(path, "one strike begins at MARKER");
        const end = path.segments[1]!;
        assert.ok(end.kind === "line");
        const start = path.segments[0]!;
        assert.ok(start.kind === "move");
        assert.ok(Math.abs(end.x - start.x - 11 * 4.278) < 0.002, "strike retains the Arial MARKER layout width");
      }
    });
  });
  it(`${kind} keeps inherited strike and RGB paint independent (${mode})`, async () => {
    const definition = style("RedStrike", '<w:strike/><w:color w:val="FF0000"/>');
    const page = await convert(fixture(kind, '<w:rStyle w:val="RedStrike"/>', definition), mode);
    const control = await convert(fixture(kind, '<w:color w:val="FF0000"/>'), mode);
    assert.deepEqual(glyphLayout(page.glyphs), glyphLayout(control.glyphs));
    const paths = page.paths.filter(path => path.strokeColor?.r === 1);
    assert.equal(paths.length, 1);
    assert.deepEqual(paths[0]!.strokeColor, {r: 1, g: 0, b: 0});
    const targets = page.glyphs.filter(glyph => glyph.color.r === 1);
    assert.equal(targets.map(glyph => glyph.unicode).join(""), "MARKER");
    const [start, end] = paths[0]!.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - targets[0]!.matrix[4] + 0.1) < 0.002);
    assert.ok(Math.abs(end.x - start.x - 11 * 4.278) < 0.002);
  });
  for (const size of [12, 24]) it(`${kind} preserves wrapped strike geometry at ${size}pt (${mode})`, async () => {
    const properties = `<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/>`;
    const text = "MARKER MARKER MARKER MARKER MARKER";
    const page = await convert(fixture(kind, properties + "<w:strike/>", "", "", text, 5400), mode);
    const control = await convert(fixture(kind, properties, "", "", text, 5400), mode);
    assert.deepEqual(glyphLayout(page.glyphs), glyphLayout(control.glyphs));
    const targets = page.glyphs.filter(glyph => glyph.fontSize === size);
    assert.ok(new Set(targets.map(glyph => glyph.baselineY)).size > 1);
    const paths = page.paths.filter(path => !control.paths.some(other => JSON.stringify(other) === JSON.stringify(path)));
    assert.ok(paths.length >= new Set(targets.map(glyph => glyph.baselineY)).size);
    // Recorded LibreOffice WASM 24.8.8.0.0 Arial single-strike metrics, in points.
    const offset = size === 12 ? 3.1 : 6.3, thickness = size === 12 ? 0.6 : 1.3;
    for (const path of paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(path.strokeWidth - thickness) < 0.001);
      const line = targets.filter(glyph => Math.abs(start.y - glyph.baselineY - offset) < 0.001);
      assert.ok(line.length, `strike offset ${start.y}`);
      assert.ok(start.x >= line[0]!.matrix[4] - 0.1 - 0.002);
      const last = line.at(-1)!;
      const right = last.matrix[4] + last.advanceWidth - 0.1;
      // Glyph paint advances differ slightly from font layout advances.
      assert.ok(end.x <= right + size * 0.278 + 0.1);
      if (start.x >= right - 0.1) {
        // xml:space="preserve" retains a separate strike over the trailing
        // Arial space at a wrap, although the display list omits its glyph.
        assert.notEqual(last, targets.at(-1));
        assert.ok(Math.abs(end.x - start.x - size * 0.278) < 0.002);
      }
    }
  });
}

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["invalid value", "output limit", "cancellation"] as const)
it(`${kind} strike preserves source and existing output on ${failure}`, async () => {
  const input = fixture(kind, failure === "invalid value" ? '<w:strike w:val="invalid"/>' : '<w:strike/>');
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  let stderr = "";
  const result = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  if (failure === "invalid value") {
    assert.equal((await result).exitCode, 1);
    assert.ok(stderr.includes("DOCX strikethrough"), stderr);
  } else await assert.rejects(async () => result, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
