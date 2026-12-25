import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { renderDocxStory } from "./docx-stories.js";
import commonWidthReference from "./fixtures/docx-story-common-width/metrics.json" with {type: "json"};
import spaceReference from "./fixtures/docx-story-space-underline/metrics.json" with {type: "json"};
import commonReference from "./fixtures/docx-story-common-underline/metrics.json" with {type: "json"};
import widthReference from "./fixtures/docx-story-underline-width/metrics.json" with {type: "json"};
import originReference from "./fixtures/docx-story-underline-origin/metrics.json" with {type: "json"};
import styledReference from "./fixtures/docx-story-underline-origin/styled.json" with {type: "json"};
import wordReference from "./fixtures/docx-story-word-underline/metrics.json" with {type: "json"};
import reference from "./fixtures/docx-story-double-underline/metrics.json" with {type: "json"};

async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  } finally { await fs.destroy(); }
}

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-double-underline/${name}.docx`, import.meta.url)));
const close = (actual: number, expected: number, tolerance = 0.15) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} vs ${expected}`);
// Recorded Matbee LibreOffice WASM 2.7.2 outputs. Zero tracking isolates the
// missing double decoration from negative-tracking endpoint geometry.
for (const route of ["sync", "file"] as const) for (const [name, lines] of Object.entries(reference))
it(`retains recorded double underline geometry in ${name} (${route})`, async () => {
  const pdf = await convert(fixture(name), route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.paths.length, 2);
  for (const expected of lines) {
    const paths = display.paths.filter(path => path.segments[0]?.kind === "move" && Math.abs(page.height - path.segments[0].y - expected.y) < 0.01);
    assert.equal(paths.length, 1);
    const path = paths[0]!, [start, end] = path.segments;
    assert.equal(start?.kind, "move"); assert.equal(end?.kind, "line");
    if (start?.kind !== "move" || end?.kind !== "line") continue;
    close(path.strokeWidth, expected.width, 0.001);
    assert.deepEqual(path.strokeColor, {r: expected.color[0], g: expected.color[1], b: expected.color[2]});
    close(start.y, end.y, 0.001);
    close(start.x, expected.intervals[0]![0]!); close(end.x, expected.intervals[0]![1]!);
  }
  const glyphs = display.glyphs.filter(g => g.unicode === "H");
  assert.equal(glyphs.length, 4);
  close(glyphs[0]!.matrix[4], lines[0]!.intervals[0]![0]!);
  close(glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth, lines[0]!.intervals[0]![1]!);
});
for (const [route, implementation] of [["command", "file"], ["async", "file"]] as const)
it(`preserves header and footer double underlines through ${route}`, async () => {
  for (const kind of ["header", "footer"]) {
    const input = fixture(`${kind}-12-solid-0-double`);
    const actual = (await convert(input, route)).getPage(0).evaluateDisplayList();
    assert.equal(actual.paths.length, 2);
    assert.deepEqual(actual, (await convert(input, implementation)).getPage(0).evaluateDisplayList());
  }
});

// Recorded Matbee LibreOffice WASM 2.7.2: HHHH, HH HH and HH  HH,
// default red and explicit blue paint, with single and none controls.
for (const route of ["sync", "file"] as const)
for (const prefix of new Set(Object.keys(wordReference).map(name => name.split("-").slice(0, 2).join("-"))))
it(`retains recorded word underline geometry in ${prefix} (${route})`, async t => {
  const controlName = prefix + "-none-default";
  const control = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-word-underline/${controlName}.docx`, import.meta.url)));
  const controlPdf = await convert(control, route);
  const plain = controlPdf.getPage(0).evaluateDisplayList();
  for (const [name, lines] of Object.entries(wordReference).filter(([name]) => name.startsWith(prefix + "-")))
  await t.test(`retains recorded word underline geometry in ${name} (${route})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-word-underline/${name}.docx`, import.meta.url)));
    const pdf = name === controlName ? controlPdf : await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    const expected = lines.flatMap(line => line.intervals.map(interval => ({...line, interval})));
    assert.equal(display.paths.length, expected.length);
    for (const [index, path] of display.paths.entries()) {
      const line = expected[index]!, [start, end] = path.segments;
      assert.equal(start?.kind, "move"); assert.equal(end?.kind, "line");
      if (start?.kind !== "move" || end?.kind !== "line") continue;
      close(page.height - start.y, line.y, 0.001); close(start.y, end.y, 0.001);
      close(path.strokeWidth, line.width, 0.001);
      assert.deepEqual(path.strokeColor, {r: line.color[0], g: line.color[1], b: line.color[2]});
      close(start.x, line.interval[0]!); close(end.x, line.interval[1]!);
    }
    assert.deepEqual(display.glyphs.map(geometry), plain.glyphs.map(geometry), "decoration preserves every glyph, color, font and position");
  });
});
for (const route of ["command", "async"] as const)
it(`preserves header and footer word underlines through ${route}`, async () => {
  for (const kind of ["header", "footer"]) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-word-underline/${kind}-two-words-blue.docx`, import.meta.url)));
    const actual = (await convert(input, route)).getPage(0).evaluateDisplayList();
    assert.equal(actual.paths.length, 2);
    assert.deepEqual(actual, (await convert(input, "file")).getPage(0).evaluateDisplayList());
  }
});

const geometry = (g: PdfPlacedGlyph) => [g.unicode, g.fontName, g.fontSize, g.color, g.matrix.map(value => Math.round(value * 1e6) / 1e6), Math.round(g.advanceWidth * 1e6) / 1e6];
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: Arial 12, "HH  HH",
// zero tracking, red glyphs and blue single/double strokes. Both double
// strokes end at 131.4, independently of the raw 41.328 font advance.
function storyUnderline(kind: "header" | "footer", underline: "single" | "double" | "none", isolated = false) {
  const tag = kind === "header" ? "hdr" : "ftr";
  const plain = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Body</w:t></w:r></w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style><w:style w:type="character" w:styleId="UnderlineParent"><w:name w:val="UnderlineParent"/><w:rPr><w:u w:val="double" w:color="0000FF"/></w:rPr></w:style></w:styles>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/></Relationships>`,
    [`word/${kind}.xml`]: `<w:${tag} xmlns:w="${w}"><w:p><w:pPr><w:jc w:val="left"/></w:pPr>${isolated ? plain("Before ") : ""}<w:r><w:rPr>${underline === "none" ? '<w:rStyle w:val="UnderlineParent"/>' : ""}<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:spacing w:val="0"/><w:sz w:val="24"/><w:color w:val="FF0000"/><w:u w:val="${underline}" w:color="0000FF"/></w:rPr><w:t xml:space="preserve">HH  HH</w:t></w:r>${isolated ? plain(" After") : ""}</w:p></w:${tag}>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["sync", "command"] as const)
for (const kind of ["header", "footer"] as const)
for (const underline of ["single", "double"] as const)
it(`uses recorded uniform ${kind} ${underline} device widths (${route})`, async () => {
  const pdf = await convert(storyUnderline(kind, underline), route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  const baseline = kind === "header" ? 47.25 : 741.4;
  const glyphs = display.glyphs.filter(glyph => glyph.unicode === "H");
  assert.equal(glyphs.length, 4);
  for (const [index, glyph] of glyphs.entries()) {
    close(glyph.matrix[4], [90.1, 98.764, 114.076, 122.74][index]!, 0.0001);
    close(page.height - glyph.baselineY, baseline, 0.0001);
    assert.equal(glyph.fontName, "LiberationSans"); assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.color, {r: 1, g: 0, b: 0});
  }
  const offsets = underline === "double" ? [0.9, 2.2] : [1.3];
  assert.equal(display.paths.length, offsets.length);
  for (const [index, path] of display.paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    close(start.x, 90.1, 0.0001); close(end.x, 131.4, 0.0001);
    close(page.height - start.y, baseline + offsets[index]!, 0.0001); close(start.y, end.y, 0.0001);
    close(path.strokeWidth, underline === "double" ? 0.4 : 0.6, 0.0001);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  }
  if (underline === "double") {
    const single = (await convert(storyUnderline(kind, "single"), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(display.glyphs.map(geometry), single.glyphs.map(geometry), "decoration leaves all glyphs unchanged");
  }
});

// Recorded actual WASM: only the middle range is decorated. The 41.3pt
// device span is independent of its 41.328pt glyph/layout advance.
for (const route of ["sync", "command"] as const)
for (const kind of ["header", "footer"] as const)
for (const underline of ["single", "double", "none"] as const)
it(`uses recorded isolated ${kind} ${underline} device widths (${route})`, async () => {
  const pdf = await convert(storyUnderline(kind, underline, true), route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  const baseline = kind === "header" ? 47.25 : 741.4;
  const glyphs = display.glyphs.filter(glyph => Math.abs(page.height - glyph.baselineY - baseline) < 0.001 && glyph.unicode.trim());
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "BeforeHHHHAfter");
  const origins = [90.1, 98.092, 104.764, 108.088, 114.76, 118.756, 128.8, 137.464, 152.776, 161.44, 173.474, 181.466, 184.79, 188.114, 194.786];
  for (const [index, glyph] of glyphs.entries()) {
    close(glyph.matrix[4], origins[index]!, 0.0001);
    assert.equal(glyph.fontName, "LiberationSans"); assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.color, {r: glyph.unicode === "H" ? 1 : 0, g: 0, b: 0});
  }
  if (underline !== "none") {
    const plain = (await convert(storyUnderline(kind, "none", true), route)).getPage(0).evaluateDisplayList();
    assert.equal(plain.paths.length, 0, "explicit reset overrides inherited double underline");
    assert.deepEqual(display.glyphs.map(geometry), plain.glyphs.map(geometry), "all glyphs, spaces and body layout stay fixed");
  }
  const offsets = underline === "none" ? [] : underline === "double" ? [0.9, 2.2] : [1.3];
  assert.equal(display.paths.length, offsets.length, "plain prefix and suffix stay undecorated");
  for (const [index, path] of display.paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    close(start.x, 128.8, 0.0001); close(end.x, 170.1, 0.0001);
    close(page.height - start.y, baseline + offsets[index]!, 0.0001); close(start.y, end.y, 0.0001);
    close(path.strokeWidth, underline === "double" ? 0.4 : 0.6, 0.0001);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  }
});

function commonStoryUnderline(kind: "header" | "footer", inheritance: "paragraph" | "defaults", underline: "single" | "double") {
  const tag = kind === "header" ? "hdr" : "ftr", decoration = `<w:u w:val="${underline}" w:color="0000FF"/>`;
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Before ")}${run("X", '<w:vertAlign w:val="baseline"/>')}${run(" After")}</w:p><w:p>${run("Second body paragraph.")}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/>${inheritance === "defaults" ? decoration : ""}</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="UnderlineParent"><w:rPr>${decoration}</w:rPr></w:style></w:styles>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/></Relationships>`,
    [`word/${kind}.xml`]: `<w:${tag} xmlns:w="${w}"><w:p><w:pPr>${inheritance === "paragraph" ? '<w:pStyle w:val="UnderlineParent"/>' : ""}<w:jc w:val="left"/></w:pPr>${run("Before ")}${run("HH  HH", '<w:spacing w:val="0"/><w:color w:val="FF0000"/>')}${run(" After")}</w:p></w:${tag}>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: common double portions
// round to whole twips before device truncation. Do not weld the 0.05pt gap.
for (const route of ["command", "sync"] as const)
for (const kind of ["header", "footer"] as const)
for (const inheritance of ["paragraph", "defaults"] as const)
it(`preserves common ${kind} double underlines inherited from ${inheritance} (${route})`, async () => {
  const pdf = await convert(commonStoryUnderline(kind, inheritance, "double"), route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  const baseline = kind === "header" ? 47.25 : inheritance === "paragraph" ? 741.6 : 741.4;
  const glyphs = display.glyphs.filter(glyph => Math.abs(page.height - glyph.baselineY - baseline) < 0.001 && glyph.unicode.trim());
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "BeforeHHHHAfter");
  const origins = [90.1, 98.092, 104.764, 108.088, 114.76, 118.756, 128.8, 137.464, 152.776, 161.44, 173.474, 181.466, 184.79, 188.114, 194.786];
  for (const [index, glyph] of glyphs.entries()) {
    close(glyph.matrix[4], origins[index]!, 0.0001);
    assert.equal(glyph.fontName, "LiberationSans"); assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.color, {r: glyph.unicode === "H" ? 1 : 0, g: 0, b: 0});
  }
  const single = (await convert(commonStoryUnderline(kind, inheritance, "single"), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(display.glyphs.map(geometry), single.glyphs.map(geometry), "all glyphs, spaces and body layout stay fixed");
  const paths = display.paths.filter(path => path.segments[0]?.kind === "move" && Math.abs(page.height - path.segments[0].y - baseline) < 3);
  assert.equal(paths.length, 6, "each color portion keeps both double strokes");
  for (const [index, path] of paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    close(page.height - start.y, baseline + [0.9, 2.2][index % 2]!, 0.0001); close(start.y, end.y, 0.0001);
    close(path.strokeWidth, 0.4, 0.0001);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
    close(start.x, [90, 128.7, 170.05][Math.floor(index / 2)]!, 0.0001);
    close(end.x, [128.7, 170, 198.75][Math.floor(index / 2)]!, 0.0001);
  }
  if (inheritance === "defaults") {
    const controls = single.paths.filter(path => path.segments[0]?.kind === "move" && Math.abs(page.height - path.segments[0].y - baseline) < 3);
    assert.equal(controls.length, 3);
    for (const [index, path] of controls.entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      close(start.x, [90, 128.7, 170.05][index]!, 0.0001);
      close(end.x, [128.7, 170, 198.75][index]!, 0.0001);
    }
  }
});

// Decoration equivalence must not merge glyph portions or hide real tracking.
for (const spacing of [undefined, 0, 20])
it(`selects common story underlines only for equivalent spacing (${spacing})`, () => {
  const style = {fontFamily: "Arial" as const, size: 12, underline: 2};
  const [line] = renderDocxStory([
    {...style, text: "Before "},
    {...style, text: "HH  HH", color: "FF0000", characterSpacing: spacing},
    {...style, text: " After"}, {text: "\n", paragraphEnd: true}
  ], 432, 792, 1, 1, "decimal", true, undefined, false, undefined, false, true);
  assert.ok(line);
  assert.equal(!!line.commonUnderline, spacing !== 20);
  assert.deepEqual(line.runs.map(run => "text" in run && run.text), ["Before ", "HH  HH", " After"]);
  assert.deepEqual(line.runs.map(run => "text" in run && run.characterSpacing), [undefined, spacing, undefined]);
  if (spacing !== 20) {
    for (const [index, run] of line.runs.entries()) {
      assert.ok("text" in run);
      close(run.x, [0, 38.7, 80.05][index]!, 0.0001);
      close(run.commonUnderlineWidth!, [38.7, 41.3, 28.7][index]!, 0.0001);
    }
  } else assert.ok(line.runs.every(run => "text" in run && run.commonUnderlineWidth === undefined));
});

function styled(kind: "header" | "footer", underline: string | undefined, wrapped = false) {
  const run = (text: string, decoration: string | undefined, properties = "") => `<w:r><w:rPr>${properties}${decoration === undefined ? "" : `<w:u w:val="${decoration}"/>`}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const paragraphs = [["Arial", 8, ""], ["Times New Roman", 12, "<w:b/>"], ["Courier New", 24, "<w:i/>"]].map(([family, size, face]) => {
    // Keep identical fonts and zero baseline position in both controls;
    // adding an underline can still start a new native layout portion.
    const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="${Number(size) * 2}"/><w:color w:val="006699"/>${face}`;
    return `<w:p>${run("Before ", undefined, properties)}${run(wrapped ? "HHHH HHHH HHHH HHHH HHHH HHHH" : "HHHH", underline, properties + '<w:position w:val="0"/>')}${run("N", "none", properties)}${run("Z", "0", properties)}${run("F", "false", properties)}${run("O", "off", properties)}${run(" After", undefined, properties)}</w:p>`;
  }).join("");
  const tag = kind === "header" ? "hdr" : "ftr";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="${wrapped ? 6000 : 12240}" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/></Relationships>`,
    [`word/${kind}.xml`]: `<w:${tag} xmlns:w="${w}">${paragraphs}</w:${tag}>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["sync", "file"] as const) for (const kind of ["header", "footer"] as const) for (const wrapped of [false, true])
it(`preserves styled story underlines in ${kind}, wrapped=${wrapped} (${route})`, async t => {
  const plain = (await convert(styled(kind, undefined, wrapped), route)).getPage(0).evaluateDisplayList();
  const single = (await convert(styled(kind, "single", wrapped), route)).getPage(0).evaluateDisplayList();
  for (const decoration of ["double", "words"] as const)
  await t.test(`preserves ${decoration} faces, sizes, glyphs, resets and adjacent plain runs in ${kind}, wrapped=${wrapped} (${route})`, async () => {
    const actual = (await convert(styled(kind, decoration, wrapped), route)).getPage(0).evaluateDisplayList();
    // Native Writer starts a new layout portion at the underline boundary.
    // Fonts and advances stay unchanged; all three underline kinds share origins.
    const fontGeometry = (g: PdfPlacedGlyph) => [g.unicode, g.fontName, g.fontSize, g.color,
      g.matrix.slice(0, 4), +g.baselineY.toFixed(6), +g.advanceWidth.toFixed(6)];
    assert.deepEqual(actual.glyphs.filter(g => g.unicode.trim()).map(fontGeometry), plain.glyphs.filter(g => g.unicode.trim()).map(fontGeometry));
    assert.deepEqual(actual.glyphs.map(geometry), single.glyphs.map(geometry));
    // LibreOffice WASM 24.8.8 / converter 2.7.2: every visible glyph, including
    // reset and adjacent plain runs. Sync retains its existing kerning controls.
    if (route === "file") {
      const expected = styledReference.find(sample => sample.kind === kind && sample.wrapped === wrapped)!;
      const glyphs = actual.glyphs.filter(g => g.unicode.trim()).sort((a, b) =>
        +b.baselineY.toFixed(6) - +a.baselineY.toFixed(6) || a.matrix[4] - b.matrix[4]);
      assert.equal(glyphs.length, expected.glyphs.length);
      for (const [index, glyph] of glyphs.entries()) {
        const target = expected.glyphs[index]!;
        assert.equal(glyph.unicode, target.text);
        assert.equal(glyph.fontSize, target.size);
        close(glyph.matrix[4], target.x, 0.05); // one layout twip
        close(glyph.baselineY, target.y, 1e-9);
      }
    }
    assert.equal(plain.paths.length, 0);
    if (decoration === "double") assert.equal(actual.paths.length, single.paths.length * 2);
    assert.ok(actual.paths.length >= (wrapped ? 10 : 3));
    for (const glyph of actual.glyphs.filter(g => decoration === "words" || g.unicode.trim())) {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2;
      const lines = actual.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < x && end.x > x
          && start.y < glyph.baselineY && start.y > glyph.baselineY - glyph.fontSize / 2;
      });
      assert.equal(lines.length, glyph.unicode === "H" ? decoration === "double" ? 2 : 1 : 0, `decoration for ${glyph.unicode}`);
      for (const line of lines) assert.deepEqual(line.strokeColor, glyph.color);
    }
  });
});

for (const decoration of ["double", "words", "common", "common double", "spaces", "uniform double", "isolated single", "isolated double"] as const)
for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps ${decoration} story underlines bounded and output atomic on ${failure} (${route})`, async t => {
  const input = decoration === "common double" ? commonStoryUnderline("header", "paragraph", "double") : decoration === "isolated single" || decoration === "isolated double" ? storyUnderline("header", decoration === "isolated single" ? "single" : "double", true) : decoration === "uniform double" ? storyUnderline("header", "double") : decoration === "spaces" ? new Uint8Array(readFileSync(new URL("./fixtures/docx-story-space-underline/story-origin-spaces-header-single-internal.docx", import.meta.url))) : decoration === "common" ? new Uint8Array(readFileSync(new URL("./fixtures/docx-story-common-width/story-common-width-rounded-header-arial-single.docx", import.meta.url))) : styled("header", decoration, true), saved = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    if (failure === "storage failure" || failure === "cancel conversion") {
      const write = PagedStorage.prototype.write; let writes = 0;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        if (++writes === 8) {
          if (failure === "storage failure") throw stopped;
          controller.abort(stopped);
        }
        return write.call(this, position, bytes);
      });
    }
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const args = ["--convert-to", "pdf", "/doc.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "storage failure") assert.equal((await operation()).exitCode, 1);
    else await assert.rejects(operation, error => failure.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === stopped);
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});

for (const [fixtureDirectory, measurements] of [["docx-story-underline-origin", originReference], ["docx-story-underline-width", widthReference]] as const)
for (const route of ["sync", "async", "file", "command"] as const)
for (const control of measurements.filter(row => row.underline === "none"
  && (route === "sync" || route === "file" || row.font === "Arial" && ("margin" in row ? row.margin === 72 : row.text === "iiii"))))
it(`aligns ${control.story} underline geometry for ${control.id} (${route})`, async () => {
  const input = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${fixtureDirectory}/${id}.docx`, import.meta.url)));
  const plain = (await convert(input(control.id), route)).getPage(0).evaluateDisplayList();
  assert.equal(plain.paths.length, 0);
  for (const row of measurements.filter(row => row.story === control.story && row.font === control.font && ("margin" in row && "margin" in control ? row.margin === control.margin : "text" in row && "text" in control && row.text === control.text) && row.underline !== "none")) {
    const pdf = await convert(input(row.id), route), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.deepEqual(display.glyphs.map(geometry), plain.glyphs.map(geometry));
    assert.equal(display.paths.length, row.lines.length);
    for (const [index, path] of display.paths.entries()) {
      const expected = row.lines[index]!, [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      close(start.x, expected.rect[0]!, 0.0001);
      close(end.x, expected.rect[2]!, 0.0001);
      close(page.height - start.y, expected.rect[1]!, 0.0001);
      close(start.y, end.y, 0.0001);
      close(path.strokeWidth, expected.width, 0.0001);
      assert.deepEqual(path.dashArray ?? [], expected.dashes.slice(1, expected.dashes.indexOf("]")).trim().split(" ").filter(Boolean).map(Number));
      assert.equal(path.dashPhase ?? 0, 0);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    }
  }
});

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Color boundaries select a
// common underline origin; uniform runs retain the text-device correction.
// Space controls retain leading/internal spaces and trim trailing spaces, with
// both single and dotted endpoints measured independently of glyph placement.
// Common widths cover three fonts and rounding-up portions (Arial "Visible "
// and Times "text"); the independently measured gaps must remain separate.
for (const [directory, measurements] of [["docx-story-common-underline", commonReference], ["docx-story-space-underline", spaceReference], ["docx-story-common-width", commonWidthReference]] as const)
for (const route of ["sync", "file", "async", "command"] as const)
for (const sample of measurements.filter(row => route === "sync" || route === "file" || (row.mode === "mixed-color" || row.mode === "internal" || row.id.includes("rounded") && row.id.endsWith("arial-single"))))
it(`keeps ${sample.id} story underline origins and glyphs (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${directory}/${sample.id}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  const glyphs = display.glyphs.filter(glyph => glyph.unicode.trim()).sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const {text, font, size, color, x, y} = sample.glyphs[index]!;
    assert.equal(glyph.unicode, text); assert.equal(glyph.fontName, font); assert.equal(glyph.fontSize, size);
    assert.deepEqual(glyph.color, {r: color![0], g: color![1], b: color![2]});
    close(glyph.matrix[4], x, 0.0001);
    close(page.height - glyph.baselineY, y, 0.0001);
  }
  assert.equal(display.paths.length, sample.lines.length, "same-color portions coalesce; plain portions have no underline");
  for (const [index, path] of display.paths.entries()) {
    const expected = sample.lines[index]!, [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    close(start.x, expected.rect[0]!, 0.0001); close(end.x, expected.rect[2]!, 0.0001);
    close(page.height - start.y, expected.rect[1]!, 0.0001); close(start.y, end.y, 0.0001);
    close(path.strokeWidth, expected.width, 0.0001);
    assert.deepEqual(path.strokeColor, {r: expected.color[0], g: expected.color[1], b: expected.color[2]});
    assert.deepEqual(path.dashArray ?? [], "dashes" in expected ? expected.dashes.slice(1, expected.dashes.indexOf("]")).trim().split(" ").filter(Boolean).map(Number) : []);
    assert.equal(path.dashPhase ?? 0, 0);
  }
});

for (const route of ["sync", "file"] as const) for (const kind of ["header", "footer"] as const)
it(`keeps explicit underline paint separate from mixed glyph colors in ${kind} (${route})`, async () => {
  const tag = kind === "header" ? "hdr" : "ftr";
  const input = (underlined: boolean) => createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p/><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/></Relationships>`,
    [`word/${kind}.xml`]: `<w:${tag} xmlns:w="${w}"><w:p>${["000000", "FF0000", "000000"].map(color => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:color w:val="${color}"/>${underlined ? '<w:u w:val="single" w:color="0000FF"/>' : ""}</w:rPr><w:t>xxxx</w:t></w:r>`).join("")}</w:p></w:${tag}>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const plain = (await convert(input(false), route)).getPage(0).evaluateDisplayList();
  const display = (await convert(input(true), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(display.glyphs.map(geometry), plain.glyphs.map(geometry));
  assert.equal(display.paths.length, 3);
  for (const [index, path] of display.paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    close(start.x, 90 + index * 24, 0.0001); close(end.x - start.x, 24, 0.0001);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  }
});
