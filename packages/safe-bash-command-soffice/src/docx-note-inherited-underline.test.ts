import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const style = (id: string, properties: string, base = "", type = "character") => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", properties: string, definitions = "", paragraph = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/></w:r>${run("Before")}${run("MARKER", properties)}${run("After")}</w:p></w:${kind}></w:${kind}s>`,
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
  it(`${kind} retains inherited underline on exactly its note runs (${mode})`, async t => {
    const control = await convert(fixture(kind, ""), mode);
    for (const [name, definitions, paragraph, properties, surrounding, target] of [
      ["plain", "", "", "", false, false],
      ["direct underline", "", "", '<w:u w:val="single"/>', false, true],
      ["direct off", "", "", '<w:u w:val="none"/>', false, false],
      ["bare underline", "", "", "<w:u/>", false, false],
      ["paragraph basedOn", style("Base", '<w:u w:val="single"/>', "", "paragraph") + style("Note", "", "Base", "paragraph"), '<w:pStyle w:val="Note"/>', "", true, true],
      ["character basedOn", style("Base", '<w:u w:val="single"/>') + style("Middle", "", "Base") + style("Target", "", "Middle"), "", '<w:rStyle w:val="Target"/>', false, true],
      ["paragraph reset", style("Note", '<w:u w:val="single"/>', "", "paragraph"), '<w:pStyle w:val="Note"/>', '<w:u w:val="none"/>', true, false],
      ["character reset", style("Target", '<w:u w:val="single"/>'), "", '<w:rStyle w:val="Target"/><w:u w:val="none"/>', false, false],
      ["repeated style value", style("Base", '<w:u w:val="single"/>') + style("Target", '<w:u w:val="single"/>', "Base"), "", '<w:rStyle w:val="Target"/>', false, true],
      ["nearest style reset", style("Base", '<w:u w:val="single"/>') + style("Target", '<w:u w:val="none"/>', "Base"), "", '<w:rStyle w:val="Target"/>', false, false],
      ["nearest style enables", style("Base", '<w:u w:val="none"/>') + style("Target", '<w:u w:val="single"/>', "Base"), "", '<w:rStyle w:val="Target"/>', false, true],
      ["character overrides paragraph", style("Note", '<w:u w:val="single"/>', "", "paragraph") + style("Target", '<w:u w:val="none"/>'), '<w:pStyle w:val="Note"/>', '<w:rStyle w:val="Target"/>', true, false],
      ["document defaults reset", '<w:docDefaults><w:rPrDefault><w:rPr><w:u w:val="single"/></w:rPr></w:rPrDefault></w:docDefaults>', "", '<w:u w:val="none"/>', true, false]
    ] as const) await t.test(`${kind} retains ${name} on exactly its note runs (${mode})`, async () => {
      const page = await convert(fixture(kind, properties, definitions, paragraph), mode);
      assert.deepEqual(glyphLayout(page.glyphs), glyphLayout(control.glyphs), "underline does not change text, font, advance or note layout");
      const text = page.glyphs.map(glyph => glyph.unicode).join("");
      const before = text.indexOf("Before"), marker = text.indexOf("MARKER"), after = text.indexOf("After");
      assert.ok(before > 0 && marker > before && after > marker, text);
      // Generated labels have a separate formatting policy; inspect the authored note body.
      for (let index = before; index < page.glyphs.length; index++) {
        const glyph = page.glyphs[index]!;
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = page.paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
            && start.y === end.y && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
        });
        const expected = index >= marker && index < after ? target : surrounding;
        assert.equal(strokes.length, Number(expected), `underline coverage for ${index}: ${glyph.unicode}`);
      }
      if (target && !surrounding) {
        const path = page.paths.find(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].x - page.glyphs[marker]!.matrix[4]) < 0.002)!;
        assert.ok(path, "one underline begins at MARKER");
        const end = path.segments[1]!;
        assert.ok(end.kind === "line");
        assert.ok(Math.abs(end.x - page.glyphs[after]!.matrix[4]) < 0.002, "underline stops before adjacent text");
      }
    });
  });
  it(`${kind} keeps inherited underline and RGB paint independent (${mode})`, async () => {
    const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
    const definition = style("RedUnderline", '<w:u w:val="single"/><w:color w:val="FF0000"/>');
    const page = await convert(fixture(kind, font + '<w:rStyle w:val="RedUnderline"/>', definition), mode);
    const control = await convert(fixture(kind, font + '<w:color w:val="FF0000"/>'), mode);
    assert.deepEqual(glyphLayout(page.glyphs), glyphLayout(control.glyphs));
    const paths = page.paths.filter(path => path.strokeColor?.r === 1);
    assert.equal(paths.length, 1);
    assert.deepEqual(paths[0]!.strokeColor, {r: 1, g: 0, b: 0});
    const targets = page.glyphs.filter(glyph => glyph.color.r === 1);
    assert.equal(targets.map(glyph => glyph.unicode).join(""), "MARKER");
    const [start, end] = paths[0]!.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: Arial 12pt MARKER.
    assert.ok(Math.abs(end.x - start.x - 51.3) < 0.1);
    assert.ok(Math.abs(start.y - targets[0]!.baselineY + 1.3) < 0.002);
    assert.ok(Math.abs(paths[0]!.strokeWidth - 0.6) < 0.002);
    assert.ok(Math.abs(start.x - targets[0]!.matrix[4]) < 0.002);
    assert.ok(Math.abs(end.x - targets.at(-1)!.matrix[4] - targets.at(-1)!.advanceWidth) < 0.002);
  });
}

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["invalid value", "output limit", "cancellation"] as const)
it(`${kind} underline preserves source and existing output on ${failure}`, async () => {
  const input = fixture(kind, '<w:rStyle w:val="Target"/>', style("Target", failure === "invalid value" ? '<w:u w:val="invalid"/>' : '<w:u w:val="single"/>'));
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
    assert.ok(stderr.includes("DOCX run underline"), stderr);
  } else await assert.rejects(async () => result, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} keeps inherited underline independent of paragraph highlight (${mode})`, async () => {
  const paragraph = style("Note", '<w:highlight w:val="yellow"/>', "", "paragraph");
  const inherited = await convert(fixture(kind, '<w:rStyle w:val="Target"/>', paragraph + style("Target", '<w:u w:val="single"/>'), '<w:pStyle w:val="Note"/>'), mode);
  const direct = await convert(fixture(kind, '<w:u w:val="single"/>', paragraph, '<w:pStyle w:val="Note"/>'), mode);
  assert.deepEqual(inherited, direct);
  assert.ok(inherited.paths.some(path => path.fillColor?.r === 1 && path.fillColor.g === 1 && path.fillColor.b === 0));
});
