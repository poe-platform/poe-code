import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const style = (id: string, properties: string, base = "", type = "character") => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
// Use fixed Courier metrics here; the recorded matrix below retains proportional-font origins.
function fixture(kind: "footnote" | "endnote", properties: string, definitions = "", paragraph = "", implicit = false) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/></w:r>${run("Before")}${run("MARKER", properties)}${run("After")}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}">${implicit || definitions.startsWith("<w:docDefaults>") ? definitions : '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>' + definitions}</w:styles>`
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

const glyphLayout = (glyphs: readonly Pick<Awaited<ReturnType<typeof convert>>["glyphs"][number], "unicode" | "matrix" | "advanceWidth" | "fontSize" | "fontName" | "color">[], portions: number[] = []) => glyphs.map(({unicode, matrix, advanceWidth, fontSize, fontName, color}, index) => {
  const start = portions.filter(start => start <= index).at(-1);
  return {unicode, matrix: matrix.map((value, component) => Math.round((value - (component === 4 && start !== undefined ? glyphs[start]!.matrix[4] : 0)) * 1000) / 1000), advanceWidth: Math.round(advanceWidth * 1000) / 1000, fontSize, fontName, color};
});

// Recorded Matbee LibreOffice WASM 2.7.2 / 24.8.8.0.0, not a live oracle.
// Writer paints formatting portions at separate origins (itrpaint.cxx).
// Exact implicit notes move MARKER by 0.014pt and After by 0.061pt;
// the Arial 12pt expansion moves them by 0.022pt and 0.072pt.
// Each portion retains its spacing; Before, font, size, color and Y stay fixed.
for (const record of [
  {name: "footnote implicit", fontName: "BAAAAA+Carlito", fontSize: 11, y: 74.75,
    text: ["B", "e", "f", "o", "r", "e", "M", "A", "R", "K", "E", "R", "A", "ft", "e", "r"],
    plain: [77.7, 83.673, 89.052, 92.176, 97.973, 101.669, 107.136, 116.53, 122.888, 128.85, 134.559, 139.927, 145.889, 152.247, 158.88, 164.358],
    underlined: [77.7, 83.673, 89.052, 92.176, 97.973, 101.669, 107.15, 116.544, 122.902, 128.864, 134.573, 139.941, 145.95, 152.308, 158.941, 164.419],
    advances: [5.973, 5.467, 3.355, 5.797, 3.828, 5.467, 9.394, 6.358, 5.962, 5.709, 5.368, 5.962, 6.358, 6.765, 5.467, 3.828]},
  {name: "footnote Arial12", fontName: "CAAAAA+LiberationSans", fontSize: 12, y: 74.55,
    text: ["B", "e", "f", "o", "r", "e", "M", "A", "R", "K", "E", "R", "A", "f", "t", "e", "r"],
    plain: [77.1, 85.092, 91.764, 95.088, 101.76, 105.756, 112.428, 122.424, 130.416, 139.08, 147.072, 155.064, 163.728, 171.72, 175.044, 178.368, 185.04],
    underlined: [77.1, 85.092, 91.764, 95.088, 101.76, 105.756, 112.45, 122.446, 130.438, 139.102, 147.094, 155.086, 163.8, 171.792, 175.116, 178.44, 185.112],
    advances: [7.992, 6.672, 3.324, 6.672, 3.996, 6.672, 9.996, 7.992, 8.664, 7.992, 7.992, 8.664, 7.992, 3.324, 3.324, 6.672, 3.996]},
  {name: "endnote implicit", fontName: "BAAAAA+Carlito", fontSize: 11, y: 682.4,
    text: ["B", "e", "f", "o", "r", "e", "M", "A", "R", "K", "E", "R", "A", "ft", "e", "r"],
    plain: [74.6, 80.573, 85.952, 89.076, 94.873, 98.569, 104.036, 113.43, 119.788, 125.75, 131.459, 136.827, 142.789, 149.147, 155.78, 161.258],
    underlined: [74.6, 80.573, 85.952, 89.076, 94.873, 98.569, 104.05, 113.444, 119.802, 125.764, 131.473, 136.841, 142.85, 149.208, 155.841, 161.319],
    advances: [5.973, 5.467, 3.355, 5.797, 3.828, 5.467, 9.394, 6.358, 5.962, 5.709, 5.368, 5.962, 6.358, 6.765, 5.467, 3.828]},
  {name: "endnote Arial12", fontName: "CAAAAA+LiberationSans", fontSize: 12, y: 685.65,
    text: ["B", "e", "f", "o", "r", "e", "M", "A", "R", "K", "E", "R", "A", "f", "t", "e", "r"],
    plain: [74.9, 82.892, 89.564, 92.888, 99.56, 103.556, 110.228, 120.224, 128.216, 136.88, 144.872, 152.864, 161.528, 169.52, 172.844, 176.168, 182.84],
    underlined: [74.9, 82.892, 89.564, 92.888, 99.56, 103.556, 110.25, 120.246, 128.238, 136.902, 144.894, 152.886, 161.6, 169.592, 172.916, 176.24, 182.912],
    advances: [7.992, 6.672, 3.324, 6.672, 3.996, 6.672, 9.996, 7.992, 8.664, 7.992, 7.992, 8.664, 7.992, 3.324, 3.324, 6.672, 3.996]},
]) it(`accepts recorded note portion shifts and rejects other layout changes (${record.name})`, () => {
  const glyphs = (xs: number[]) => xs.map((x, index) => ({
    unicode: record.text[index]!, matrix: [1, 0, 0, 1, x, record.y] satisfies [number, number, number, number, number, number],
    advanceWidth: record.advances[index]!, fontSize: record.fontSize,
    fontName: record.fontName, color: {r: 0, g: 0, b: 0}
  }));
  const plain = glyphs(record.plain), underlined = glyphs(record.underlined);
  assert.notDeepEqual(glyphLayout(underlined), glyphLayout(plain), "global X equality rejects the reference");
  assert.deepEqual(glyphLayout(underlined, [6, 12]), glyphLayout(plain, [6, 12]));
  for (const mutate of [
    (g: typeof plain) => {g[0]!.matrix[4]! += 0.01;}, // unchanged prefix
    (g: typeof plain) => {g[7]!.matrix[4]! += 0.01;}, // MARKER spacing
    (g: typeof plain) => {g[13]!.matrix[4]! += 0.01;}, // After spacing
    (g: typeof plain) => {g[6]!.matrix[5]! += 0.01;},
    (g: typeof plain) => {g[6]!.unicode = "X";},
    (g: typeof plain) => {g[6]!.fontName = "Other";},
    (g: typeof plain) => {g[6]!.fontSize += 1;},
    (g: typeof plain) => {g[6]!.color.r = 1;},
    (g: typeof plain) => {g[6]!.advanceWidth += 0.01;}
  ]) {
    const changed = structuredClone(underlined);
    mutate(changed);
    assert.notDeepEqual(glyphLayout(changed, [6, 12]), glyphLayout(plain, [6, 12]));
  }
});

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
      ["document defaults reset", '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/><w:u w:val="single"/></w:rPr></w:rPrDefault></w:docDefaults>', "", '<w:u w:val="none"/>', true, false]
    ] as const) await t.test(`${kind} retains ${name} on exactly its note runs (${mode})`, async () => {
      const page = await convert(fixture(kind, properties, definitions, paragraph), mode);
      const text = page.glyphs.map(glyph => glyph.unicode).join("");
      const before = text.indexOf("Before"), marker = text.indexOf("MARKER"), after = text.indexOf("After");
      assert.ok(before > 0 && marker > before && after > marker, text);
      const baseline = name === "document defaults reset" ? await convert(fixture(kind, "", definitions.replace('<w:u w:val="single"/>', '<w:u w:val="none"/>')), mode) : control;
      assert.deepEqual(glyphLayout(page.glyphs), glyphLayout(baseline.glyphs), "underline preserves text, font, advance and absolute positions");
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
    const font = '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/>';
    const definition = style("RedUnderline", '<w:u w:val="single"/><w:color w:val="FF0000"/>');
    const page = await convert(fixture(kind, font + '<w:rStyle w:val="RedUnderline"/>', definition), mode);
    const control = await convert(fixture(kind, font + '<w:color w:val="FF0000"/>'), mode);
    const text = page.glyphs.map(glyph => glyph.unicode).join("");
    const portions = [text.indexOf("MARKER"), text.indexOf("After")];
    assert.ok(portions[0]! > 0 && portions[1]! > portions[0]!);
    assert.deepEqual(glyphLayout(page.glyphs, portions), glyphLayout(control.glyphs, portions));
    const direct = await convert(fixture(kind, font + '<w:color w:val="FF0000"/><w:u w:val="single"/>'), mode);
    assert.deepEqual(glyphLayout(page.glyphs), glyphLayout(direct.glyphs), "inherited and direct underline retain the same absolute origins");
    const paths = page.paths.filter(path => path.strokeColor?.r === 1);
    assert.equal(paths.length, 1);
    assert.deepEqual(paths[0]!.strokeColor, {r: 1, g: 0, b: 0});
    const targets = page.glyphs.filter(glyph => glyph.color.r === 1);
    assert.equal(targets.map(glyph => glyph.unicode).join(""), "MARKER");
    const [start, end] = paths[0]!.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: Courier New 12pt MARKER.
    assert.ok(Math.abs(end.x - start.x - 43.2) < 0.1);
    assert.ok(Math.abs(start.y - targets[0]!.baselineY + 1.9) < 0.002);
    assert.ok(Math.abs(paths[0]!.strokeWidth - 0.8) < 0.002);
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

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} paints recorded proportional underline portions (${mode})`, async () => {
  const control = await convert(fixture(kind, "", "", "", true), mode);
  const page = await convert(fixture(kind, '<w:u w:val="single"/>', "", "", true), mode);
  const text = page.glyphs.map(glyph => glyph.unicode).join("");
  const marker = text.indexOf("MARKER"), after = text.indexOf("After");
  assert.deepEqual(glyphLayout(page.glyphs, [marker, after]), glyphLayout(control.glyphs, [marker, after]));
  for (const [index, shift] of [[marker, 0.014], [after, 0.061]] as const)
    assert.ok(Math.abs(page.glyphs[index]!.matrix[4] - control.glyphs[index]!.matrix[4] - shift) < 0.001);
  const strokes = page.paths.filter(path => path.segments[0]?.kind === "move" && path.segments[1]?.kind === "line");
  assert.equal(strokes.length, 1);
  const [start, end] = strokes[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.x - page.glyphs[marker]!.matrix[4]) < 0.001);
  assert.ok(Math.abs(end.x - start.x - 38.8) < 0.001);
});
