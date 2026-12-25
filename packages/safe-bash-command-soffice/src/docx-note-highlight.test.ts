import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, type PdfEvaluatedPath } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function fixture(kind: "footnote" | "endnote", color: string, wrapped = false, highlighted = true, foreground = "", font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>') {
  const target = wrapped ? "MARKER MARKER MARKER MARKER" : "MARKER";
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="${wrapped ? 5400 : 12240}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run("Before", font)}${run(target, font + foreground + (highlighted ? `<w:highlight w:val="${color}"/>` : ""))}${run("None", font + (highlighted ? '<w:highlight w:val="none"/>' : ""))}${run("After", font)}</w:p></w:${kind}></w:${kind}s>`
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
function bounds(path: PdfEvaluatedPath) {
  const points = path.segments.flatMap(segment => segment.kind === "rect" ? [[segment.x, segment.y], [segment.x + segment.width, segment.y + segment.height]]
    : segment.kind === "move" || segment.kind === "line" ? [[segment.x, segment.y]] : []);
  return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
}
for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const color of ["yellow", "cyan"] as const) for (const wrapped of [false, true])
it(`${kind} paints ${color} highlight with exact run bounds and none reset (wrapped=${wrapped}, ${mode})`, async () => {
  const page = await convert(fixture(kind, color, wrapped), mode);
  const control = await convert(fixture(kind, color, wrapped, false), mode);
  const layout = (glyphs: typeof page.glyphs) => glyphs.map(({unicode, matrix, advanceWidth, fontSize, color}) => ({unicode, matrix: matrix.filter((_, index) => index !== 4).map(value => Math.round(value * 1000) / 1000), advanceWidth: Math.round(advanceWidth * 1000) / 1000, fontSize, color}));
  assert.deepEqual(layout(page.glyphs), layout(control.glyphs), "highlight preserves spelling, font advances, baselines and foreground");
  const backgrounds = page.paths.filter(path => path.fillColor && !control.paths.some(other => JSON.stringify(other) === JSON.stringify(path)));
  assert.ok(backgrounds.length);
  const rectangles = backgrounds.map(path => {
    assert.deepEqual(path.fillColor, color === "yellow" ? {r: 1, g: 1, b: 0} : {r: 0, g: 1, b: 1});
    const operation = page.operations!.findIndex(op => op.kind === "path" && op.value === path);
    assert.ok(page.operations!.slice(operation + 1).some(op => op.kind === "glyph"), "paint background before glyphs");
    return bounds(path);
  });
  assert.equal(new Set(rectangles.map(rect => rect[1])).size > 1, wrapped);
  const text = page.glyphs.map(glyph => glyph.unicode).join("");
  const first = text.indexOf("MARKER"), last = text.indexOf("None");
  assert.ok(first > 0 && last > first, text);
  for (const [index, glyph] of page.glyphs.entries()) {
    const x = glyph.matrix[4] + glyph.advanceWidth / 2;
    const behind = rectangles.filter(rect => x > rect[0]! && x < rect[2]! && glyph.baselineY > rect[1]! && glyph.baselineY < rect[3]!);
    assert.equal(behind.length, Number(index >= first && index < last), `highlight coverage for ${index}: ${glyph.unicode}`);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
  // Independently recorded LibreOffice WASM 24.8.8 / converter 2.7.2.
  // Backgrounds snap inward; formatting portions finish on the twip grid.
  const expected = wrapped
    ? kind === "footnote" ? [[113, 99.85, 167.55, 113.6], [72, 85.85, 181.35, 99.6], [72, 72.05, 123.35, 85.8]]
      : [[109.9, 679.35, 164.45, 693.1], [72, 665.35, 181.35, 679.1], [72, 651.55, 123.35, 665.3]]
    : kind === "footnote" ? [[113, 72.25, 164.25, 86]] : [[109.9, 679.35, 161.15, 693.1]];
  assert.deepEqual(rectangles.map(rect => rect.map(value => Math.round(value! * 100) / 100)), expected);
  const origins = wrapped ? [kind === "footnote" ? 113.05 : 109.95, 123.45, 152.15]
    : kind === "footnote" ? [113.05, 164.4, 193.1] : [109.95, 161.3, 190];
  assert.deepEqual(["MARKER", "None", "After"].map(word => Math.round(page.glyphs[text.indexOf(word)]!.matrix[4] * 1000) / 1000), origins);

});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} keeps highlight and foreground color independent (${mode})`, async () => {
  const page = await convert(fixture(kind, "yellow", false, true, '<w:color w:val="FF0000"/>'), mode);
  const text = page.glyphs.map(g => g.unicode).join("");
  const first = text.indexOf("MARKER"), last = text.indexOf("None");
  assert.ok(first > 0 && last > first);
  for (const [index, glyph] of page.glyphs.entries()) assert.deepEqual(glyph.color,
    index >= first && index < last ? {r: 1, g: 0, b: 0} : {r: 0, g: 0, b: 0});
  assert.ok(page.paths.some(path => path.fillColor?.r === 1 && path.fillColor.g === 1 && path.fillColor.b === 0));
});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} retains highlight when the run has no other formatting (${mode})`, async () => {
  const page = await convert(fixture(kind, "cyan", false, true, "", ""), mode);
  const rectangles = page.paths.filter(path => path.fillColor?.r === 0 && path.fillColor.g === 1 && path.fillColor.b === 1).map(bounds);
  const marked = page.glyphs.filter(g => rectangles.some(rect => g.matrix[4] + g.advanceWidth / 2 > rect[0]! && g.matrix[4] + g.advanceWidth / 2 < rect[2]! && g.baselineY > rect[1]! && g.baselineY < rect[3]!));
  assert.equal(marked.map(g => g.unicode).join(""), "MARKER");
});

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["invalid color", "output limit", "cancellation"] as const)
it(`${kind} highlight preserves source and existing output on ${failure}`, async () => {
  const input = fixture(kind, failure === "invalid color" ? "invalid" : "yellow");
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  let stderr = "";
  const result = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  if (failure === "invalid color") {
    assert.equal((await result).exitCode, 1);
    assert.ok(stderr.includes("highlight"), stderr);
  } else await assert.rejects(async () => result, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const source of ["paragraph", "basedOn", "style reset", "character"] as const)
it(`${kind} inherits only paragraph highlighting and resets individual runs (${source}, ${mode})`, async () => {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="${source === "character" ? "character" : "paragraph"}" w:styleId="Paint"><w:name w:val="Paint"/><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Paint"/>${source === "style reset" ? '<w:rPr><w:highlight w:val="none"/></w:rPr>' : ""}</w:style></w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:pPr><w:pStyle w:val="${source === "character" ? "Normal" : source === "basedOn" || source === "style reset" ? "Derived" : "Paint"}"/></w:pPr><w:r><w:${kind}Ref/></w:r>${run("Before", '<w:rStyle w:val="Paint"/>')}${run("MARKER", '<w:highlight w:val="none"/>')}${run("After")}${run("Green", '<w:highlight w:val="green"/>')}${run("Yellow", '<w:highlight w:val="yellow"/>')}</w:p><w:p>${run("Plain")}</w:p></w:${kind}></w:${kind}s>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const page = await convert(input, mode);
  const painted = (r: number, g: number, b: number) => {
    const rectangles = page.paths.filter(path => path.fillColor?.r === r && path.fillColor.g === g && path.fillColor.b === b).map(bounds);
    for (const rect of rectangles) {
      const glyphs = page.glyphs.filter(glyph => glyph.matrix[4] + glyph.advanceWidth / 2 > rect[0]! && glyph.matrix[4] + glyph.advanceWidth / 2 < rect[2]! && glyph.baselineY > rect[1]! && glyph.baselineY < rect[3]!);
      assert.ok(glyphs.length);
      assert.ok(Math.abs(rect[0]! - glyphs[0]!.matrix[4]) < 0.100001, `inherited start: ${rect[0]! - glyphs[0]!.matrix[4]}`);
      assert.ok(Math.abs(rect[2]! - glyphs.at(-1)!.matrix[4] - glyphs.at(-1)!.advanceWidth) < 0.100001, `inherited end: ${rect[2]! - glyphs.at(-1)!.matrix[4] - glyphs.at(-1)!.advanceWidth}`);
    }
    return page.glyphs.filter(glyph => rectangles.some(rect => glyph.matrix[4] + glyph.advanceWidth / 2 > rect[0]! && glyph.matrix[4] + glyph.advanceWidth / 2 < rect[2]! && glyph.baselineY > rect[1]! && glyph.baselineY < rect[3]!)).map(glyph => glyph.unicode).join("");
  };
  assert.equal(painted(1, 1, 0), source === "character" || source === "style reset" ? "Yellow" : `${kind === "footnote" ? "1" : "i"}BeforeAfterYellow`);
  assert.equal(painted(0, 1, 0), "Green");
  for (const glyph of page.glyphs) assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const source of ["paragraph", "basedOn", "style reset", "character"] as const)
it(`${kind} retains recorded proportional highlight bands (${source}, ${mode})`, async () => {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:style w:type="${source === "character" ? "character" : "paragraph"}" w:styleId="Paint"><w:name w:val="Paint"/><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Paint"/>${source === "style reset" ? '<w:rPr><w:highlight w:val="none"/></w:rPr>' : ""}</w:style></w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:pPr><w:pStyle w:val="${source === "character" ? "Normal" : source === "basedOn" || source === "style reset" ? "Derived" : "Paint"}"/></w:pPr><w:r><w:${kind}Ref/></w:r>${run("Before", '<w:rStyle w:val="Paint"/>')}${run("MARKER", '<w:highlight w:val="none"/>')}${run("After")}${run("Green", '<w:highlight w:val="green"/>')}${run("Yellow", '<w:highlight w:val="yellow"/>')}</w:p><w:p>${run("Plain")}</w:p></w:${kind}></w:${kind}s>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const page = await convert(input, mode);
  const painted = (r: number, g: number, b: number) => {
    const rectangles = page.paths.filter(path => path.fillColor?.r === r && path.fillColor.g === g && path.fillColor.b === b).map(bounds);
    const footnote = kind === "footnote";
    const expected = g === 1 && r === 0 ? [[footnote ? 168.2 : 165.1, footnote ? 195.55 : 192.45]]
      : source === "character" || source === "style reset" ? [[footnote ? 195.6 : 192.5, footnote ? 224.25 : 221.15]]
      : footnote ? [[72, 77.55], [77.6, 107.05], [145.9, 168.15], [195.6, 224.25]]
        : [[72, 74.45], [74.5, 103.95], [142.8, 165.05], [192.5, 221.15]];
    assert.deepEqual(rectangles.map(rect => [rect[0], rect[2]].map(value => Math.round(value! * 100) / 100)), expected);
    assert.ok(rectangles.every(rect => Math.abs(rect[3]! - rect[1]! - 13.45) < 0.001));
    return page.glyphs.filter(glyph => rectangles.some(rect => glyph.matrix[4] + glyph.advanceWidth / 2 > rect[0]! && glyph.matrix[4] + glyph.advanceWidth / 2 < rect[2]! && glyph.baselineY > rect[1]! && glyph.baselineY < rect[3]!)).map(glyph => glyph.unicode).join("");
  };
  assert.equal(painted(1, 1, 0), source === "character" || source === "style reset" ? "Yellow" : `${kind === "footnote" ? "1" : "i"}BeforeAfterYellow`);
  assert.equal(painted(0, 1, 0), "Green");
  for (const glyph of page.glyphs) assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
});
