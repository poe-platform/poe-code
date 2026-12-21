import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
type Story = "body" | "footnote" | "endnote" | "table" | "header" | "footer";
type Route = "command" | "sync" | "file" | "async";
function fixture(kind: Story, content: string, definitions = "", paragraph = "", width = 12240) {
  const paragraphXml = `<w:p><w:pPr>${paragraph}</w:pPr>${content}</w:p>`;
  const headerFooter = kind === "header" || kind === "footer";
  const body = kind === "table" ? `<w:tbl><w:tblPr><w:tblW w:w="${width - 2880}" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width - 2880}"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="${width - 2880}" w:type="dxa"/></w:tcPr>${paragraphXml}</w:tc></w:tr></w:tbl>`
    : kind === "body" ? paragraphXml : `<w:p>${run("Body", '<w:u w:val="none"/>')}${headerFooter ? "" : `<w:r><w:rPr><w:u w:val="none"/></w:rPr><w:${kind}Reference w:id="1"/></w:r>`}</w:p>`;
  const part = headerFooter ? kind : `${kind}s`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr>${headerFooter ? `<w:${kind}Reference w:type="default" r:id="story"/>` : ""}<w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships>${kind === "body" || kind === "table" ? "" : `<Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${part}" Target="${part}.xml"/>`}</Relationships>`,
    ...(kind === "body" || kind === "table" ? {} : {[`word/${part}.xml`]: headerFooter ? `<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${namespace}">${paragraphXml}</w:${kind === "header" ? "hdr" : "ftr"}>` : `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1">${paragraphXml}</w:${kind}></w:${kind}s>`}),
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}
async function convert(input: Uint8Array, route: Route) {
  input = new Uint8Array(input);
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  await fs.destroy();
  return display;
}
const layout = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, matrix: g.matrix.map(n => Math.round(n * 1e6) / 1e6)}));
// These controls isolate character tracking from authored pair kerning.
const font = (family: string, size: number) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/><w:kern w:val="0"/>`;
import measurements from "./fixtures/docx-straight-tracking/metrics.json" with {type: "json"};
import regions from "./fixtures/docx-straight-tracking/regions.json" with {type: "json"};
import storyWords from "./fixtures/docx-straight-tracking/story-words.json" with {type: "json"};
import storyDouble from "./fixtures/docx-straight-tracking/story-double.json" with {type: "json"};
import cellDouble from "./fixtures/docx-straight-tracking/cell-double.json" with {type: "json"};
import cellWords from "./fixtures/docx-straight-tracking/cell-words.json" with {type: "json"};
import cellWordTracking from "./fixtures/docx-straight-tracking/cell-word-tracking.json" with {type: "json"};
import compositions from "./fixtures/docx-straight-tracking/compositions.json" with {type: "json"};

async function referenceInput(story: string, style: string, spacing: number) {
  const entries = readZipArchiveEntries(await readFile(new URL(`./fixtures/docx-straight-tracking/${story}.docx`, import.meta.url)));
  const part = story === "body" || story === "table" ? "word/document.xml" : story === "header" || story === "footer" ? `word/${story}-script.xml` : `word/${story}s.xml`;
  const xml = new TextDecoder().decode(entries.get(part)).replace('<w:u w:val="single"/>', `<w:u w:val="${style}"/>`).replace('<w:spacing w:val="-40"/>', `<w:spacing w:val="${spacing}"/>`);
  entries.set(part, new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// Recorded Matbee LibreOffice WASM 2.7.2 header/footer word spans, including
// negative tracking clamped to one sixth of the font height at 8pt.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of storyWords.filter(sample => route === "command" || route === "sync" || sample.size === 12 && sample.text === "HH  HH" && sample.spacing !== 0))
it(`paints ${sample.story} word underline ${sample.size}pt ${sample.text} tracking ${sample.spacing} (${route})`, async () => {
  const entries = readZipArchiveEntries(await referenceInput(sample.story, "words", sample.spacing));
  const part = `word/${sample.story}-script.xml`;
  const xml = new TextDecoder().decode(entries.get(part))
    .replace(`<w:spacing w:val="${sample.spacing}"/><w:sz w:val="24"/>`, `<w:spacing w:val="${sample.spacing}"/><w:sz w:val="${sample.size * 2}"/>`)
    .replace('<w:u w:val="words"/>', '<w:u w:val="words" w:color="0000FF"/><w:color w:val="FF0000"/>')
    .replace("HHHH", sample.text);
  entries.set(part, new TextEncoder().encode(xml));
  const actual = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  entries.set(part, new TextEncoder().encode(xml.replace('w:val="words"', 'w:val="none"')));
  const plain = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  assert.deepEqual(layout(actual), layout(plain), "underlines preserve glyph positions, faces, sizes and colors");
  const strokes = actual.paths.filter(path => path.strokeColor?.b === 1);
  assert.deepEqual(actual.paths.filter(path => !strokes.includes(path)), plain.paths);
  assert.equal(strokes.length, sample.intervals.length);
  for (const [index, path] of strokes.entries()) {
    const [start, end] = path.segments, expected = sample.intervals[index]!;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.ok(Math.abs(792 - start.y - sample.y) < 0.001);
    assert.ok(Math.abs(start.x - expected[0]!) < 0.15, `start ${start.x}, expected ${expected[0]}`);
    assert.ok(Math.abs(end.x - expected[1]!) < 0.15, `end ${end.x}, expected ${expected[1]}`);
    assert.equal(path.strokeWidth, sample.width);
    assert.equal(path.lineCap ?? 0, 0);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  }
});

for (const route of ["command", "sync"] as const)
for (const story of ["header", "footer"] as const)
for (const spacing of [-40, 40])
it(`preserves wrapped ${story} word underlines, spaces and resets at tracking ${spacing} (${route})`, async () => {
  const properties = font("Arial", 12) + `<w:spacing w:val="${spacing}"/>`;
  const content = (underline: string) => run("Before ", font("Arial", 12))
    + run("HH  HH HH  HH HH  HH HH  HH", properties + `<w:u w:val="${underline}" w:color="0000FF"/>`)
    + run("reset", font("Arial", 12) + '<w:rStyle w:val="Underlined"/><w:u w:val="none"/>')
    + run(" after", font("Arial", 12));
  const definitions = '<w:style w:type="character" w:styleId="Underlined"><w:name w:val="Underlined"/><w:rPr><w:u w:val="words"/></w:rPr></w:style>';
  const actual = await convert(fixture(story, content("words"), definitions, "", 5400), route);
  const plain = await convert(fixture(story, content("none"), definitions, "", 5400), route);
  assert.deepEqual(layout(actual), layout(plain));
  const glyphs = actual.glyphs.filter(g => g.unicode === "H");
  assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 1, "exercise wrapped lines");
  assert.equal(actual.paths.length, 8);
  assert.equal(plain.paths.length, 0);
  for (const [index, path] of actual.paths.entries()) {
    const [start, end] = path.segments, first = glyphs[index * 2]!;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    // Decoration uses layout advances (Arial H=722, space=278 units),
    // while painted spaces use quantized embedded widths. Anchor each line
    // at its first painted glyph; underline origins share that device offset.
    const lineFirst = glyphs.find(g => g.baselineY === first.baselineY)!;
    const prefix = actual.glyphs.slice(actual.glyphs.indexOf(lineFirst), actual.glyphs.indexOf(first));
    const tracking = Math.trunc(spacing / 20 / 12 * 1000) * 12 / 1000;
    const left = lineFirst.matrix[4] + prefix.reduce((x, glyph) => x + (glyph.unicode === " " ? 3.336 : 8.664) + tracking, 0);
    assert.ok(Math.abs(start.x - left) < 0.001);
    assert.ok(Math.abs(end.x - (left + 2 * (8.664 + tracking))) < 0.001);
    assert.ok(Math.abs(start.y - (first.baselineY - 1.3)) < 0.001);
    assert.equal(end.y, start.y);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  }
});

// Recorded Matbee LibreOffice WASM 2.7.2 table word-underline strokes and controls.
for (const route of ["command", "sync", "file", "async"] as const)
for (const text of new Set(cellWords.map(sample => sample.text)))
for (const color of new Set(cellWords.map(sample => sample.color)))
if (route === "command" || route === "sync" || text === "HH  HH" && color === "blue")
it(`paints table underlines on ${JSON.stringify(text)} in ${color} (${route})`, async () => {
  let plain: Awaited<ReturnType<typeof convert>> | undefined;
  for (const sample of cellWords.filter(sample => sample.text === text && sample.color === color
    && (route === "command" || route === "sync" || sample.style === "words"))) {
    const entries = readZipArchiveEntries(await referenceInput("table", sample.style, 0));
    const xml = new TextDecoder().decode(entries.get("word/document.xml"))
      .replace(`<w:u w:val="${sample.style}"/>`, `<w:u w:val="${sample.style}"${sample.color === "blue" ? ' w:color="0000FF"' : ""}/><w:color w:val="FF0000"/>`)
      .replace("HHHH", sample.text);
    entries.set("word/document.xml", new TextEncoder().encode(xml));
    const actual = sample.style === "none" && plain ? plain : await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
    entries.set("word/document.xml", new TextEncoder().encode(xml.replace(`w:val="${sample.style}"`, 'w:val="none"')));
    plain ??= sample.style === "none" ? actual : await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
    assert.deepEqual(layout(actual), layout(plain), "underline preserves all glyph positions, faces, sizes and colors");
    const strokes = actual.paths.filter(path => path.strokeWidth === 0.6);
    assert.deepEqual(actual.paths.filter(path => !strokes.includes(path)), plain.paths);
    const expected = sample.lines.flatMap(line => line.intervals.map(interval => ({...line, interval})));
    assert.equal(strokes.length, expected.length);
    for (const [index, stroke] of strokes.entries()) {
      const reference = expected[index]!, [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(792 - start.y - reference.y) < 0.001);
      assert.ok(Math.abs(start.x - reference.interval[0]!) < 0.15);
      assert.ok(Math.abs(end.x - reference.interval[1]!) < 0.15);
      assert.equal(stroke.strokeWidth, reference.width);
      assert.equal(stroke.lineCap ?? 0, 0);
      assert.deepEqual(Object.values(stroke.strokeColor!), reference.color);
    }
  }
});

// Recorded converter 2.7.2 WASM word strokes, including 8pt tracking clamping.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of cellWordTracking.filter(sample => route === "command" || route === "sync" || sample.size === 12 && sample.text === "HH HH" && sample.spacing === -40))
it(`paints each table word endpoint at ${sample.size}pt ${JSON.stringify(sample.text)} tracking ${sample.spacing} (${route})`, async () => {
  const entries = readZipArchiveEntries(await referenceInput("table", "words", sample.spacing));
  const xml = new TextDecoder().decode(entries.get("word/document.xml"))
    .replace(`<w:spacing w:val="${sample.spacing}"/><w:sz w:val="24"/>`, `<w:spacing w:val="${sample.spacing}"/><w:sz w:val="${sample.size * 2}"/>`)
    .replace('<w:u w:val="words"/>', '<w:u w:val="words" w:color="0000FF"/><w:color w:val="FF0000"/>')
    .replace("HHHH", sample.text);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  const actual = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  entries.set("word/document.xml", new TextEncoder().encode(xml.replace('w:val="words"', 'w:val="none"')));
  const plain = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  assert.deepEqual(layout(actual), layout(plain), "word endpoints preserve glyph layout, font, size and color");
  const strokes = actual.paths.filter(path => path.strokeColor?.b === 1);
  assert.deepEqual(actual.paths.filter(path => !strokes.includes(path)), plain.paths);
  assert.equal(strokes.length, sample.intervals.length);
  for (const [index, stroke] of strokes.entries()) {
    const [start, end] = stroke.segments, interval = sample.intervals[index]!;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.ok(Math.abs(792 - start.y - sample.y) < 0.001);
    assert.ok(Math.abs(start.x - interval[0]!) < 0.15);
    assert.ok(Math.abs(end.x - interval[1]!) < 0.15, `word ${index} endpoint ${end.x}, expected ${interval[1]}`);
    assert.equal(stroke.strokeWidth, sample.width);
    assert.equal(stroke.lineCap ?? 0, 0);
    assert.deepEqual(stroke.strokeColor, {r: 0, g: 0, b: 1});
  }
});

// Recorded Matbee LibreOffice WASM 2.7.2 table double-underline strokes.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of cellDouble.filter(sample => route === "command" || route === "sync" || sample.size === 12 && sample.text === "HHHH" && sample.spacing === 0))
it(`paints table double underline ${sample.size}pt ${sample.text} tracking ${sample.spacing} (${route})`, async () => {
  const entries = readZipArchiveEntries(await referenceInput("table", "double", sample.spacing));
  const xml = new TextDecoder().decode(entries.get("word/document.xml")).replace(`<w:spacing w:val="${sample.spacing}"/><w:sz w:val="24"/>`, `<w:spacing w:val="${sample.spacing}"/><w:sz w:val="${sample.size * 2}"/>`).replace("HHHH", sample.text);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  const actual = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  entries.set("word/document.xml", new TextEncoder().encode(xml.replace('<w:u w:val="double"/>', '<w:u w:val="none"/>')));
  const plain = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  assert.deepEqual(layout(actual), layout(plain), "decoration preserves glyph positions, faces, sizes and colors");
  const strokes = actual.paths.filter(path => path.strokeWidth === sample.width);
  assert.equal(strokes.length, 2);
  assert.deepEqual(actual.paths.filter(path => !strokes.includes(path)), plain.paths);
  for (const [index, path] of strokes.entries()) {
    const start = path.segments[0], end = path.segments.at(-1);
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.ok(Math.abs(792 - start.y - sample.ys[index]!) < 0.001);
    assert.ok(Math.abs(start.x - sample.start) < 0.15);
    assert.ok(Math.abs(end.x - sample.end) < 0.15, `endpoint ${end.x}, expected ${sample.end}`);
    assert.equal(path.lineCap ?? 0, 0);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
  }
});

// Recorded Matbee LibreOffice WASM 2.7.2 header/footer double-underline strokes.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of storyDouble.filter(sample => route === "command" || route === "sync" || sample.size === 12 && sample.text === "HHHH" && sample.spacing === -40))
it(`paints ${sample.story} double underline ${sample.size}pt ${sample.text} tracking ${sample.spacing} (${route})`, async () => {
  const entries = readZipArchiveEntries(await referenceInput(sample.story, "double", sample.spacing));
  // Preserve the formatting boundary when removing decoration from the control.
  const xml = new TextDecoder().decode(entries.get(`word/${sample.story}-script.xml`)).replace(`<w:spacing w:val="${sample.spacing}"/><w:sz w:val="24"/>`, `<w:spacing w:val="${sample.spacing}"/><w:sz w:val="${sample.size * 2}"/>`).replace("HHHH", sample.text).replace('<w:u w:val="double"/>', '<w:position w:val="0"/><w:u w:val="double"/>');
  entries.set(`word/${sample.story}-script.xml`, new TextEncoder().encode(xml));
  const actual = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  entries.set(`word/${sample.story}-script.xml`, new TextEncoder().encode(xml.replace('<w:u w:val="double"/>', '<w:u w:val="none"/>')));
  const plain = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  assert.deepEqual(layout(actual), layout(plain), "decoration preserves glyph positions, faces, sizes and colors");
  const strokes = actual.paths.filter(path => path.strokeWidth === sample.width);
  assert.deepEqual(actual.paths.filter(path => !strokes.includes(path)), plain.paths);
  assert.deepEqual([...new Set(strokes.map(path => {
    const start = path.segments[0];
    assert.ok(start?.kind === "move");
    return Math.round((792 - start.y) * 1000) / 1000;
  }))].sort((a, b) => a - b), sample.ys);
  for (const y of sample.ys) {
    const spans = strokes.flatMap(path => {
      const start = path.segments[0], end = path.segments.at(-1);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.equal(path.lineCap ?? 0, 0);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      return Math.abs(792 - start.y - y) < 0.001 ? [[start.x, end.x] as const] : [];
    }).sort((a, b) => a[0] - b[0]);
    assert.ok(spans.length);
    assert.ok(Math.abs(spans[0]![0] - sample.start) < 0.15);
    let right = spans[0]![1];
    for (const [left, end] of spans.slice(1)) {
      assert.ok(left <= right + 0.001, `underline gap ${right}..${left}`);
      right = Math.max(right, end);
    }
    assert.ok(Math.abs(right - sample.end) < 0.15, `endpoint ${right}, expected ${sample.end}`);
  }
});

// Recorded font-derived stroke centers; all four faces share these metrics.
for (const route of ["command", "sync"] as const)
for (const [family, size, offsets, width] of [
  ["Arial", 12, [0.9, 2.2], 0.4], ["Arial", 24, [1.8, 4.2], 0.8],
  ["Courier New", 12, [1.4, 2.9], 0.5], ["Courier New", 24, [2.6, 5.9], 1.1],
  ["Times New Roman", 12, [1, 2.3], 0.4], ["Times New Roman", 24, [1.9, 4.3], 0.8]
] as const)
it(`paints table double underline with ${family} ${size}pt faces and wrapping (${route})`, async () => {
  for (const face of ["", "<w:b/>", "<w:i/>", "<w:b/><w:i/>"]) {
    const content = (underline: string) => run("Before ", font(family, size))
      + run("HH HH HH HH HH HH HH HH", font(family, size) + face + `<w:u w:val="${underline}" w:color="12ABCD"/>`)
      + run("reset", font(family, size) + '<w:rStyle w:val="Underlined"/><w:u w:val="none"/>')
      + run(" after", font(family, size));
    const definitions = '<w:style w:type="character" w:styleId="Underlined"><w:name w:val="Underlined"/><w:rPr><w:u w:val="double"/></w:rPr></w:style>';
    const actual = await convert(fixture("table", content("double"), definitions, "", 5400), route);
    const plain = await convert(fixture("table", content("none"), definitions, "", 5400), route);
    assert.deepEqual(layout(actual), layout(plain));
    const strokes = actual.paths.filter(path => path.strokeColor && Math.abs(path.strokeColor.g * 255 - 171) < 0.001);
    assert.ok(new Set(actual.glyphs.filter(g => g.unicode === "H").map(g => g.baselineY)).size > 1);
    assert.deepEqual(actual.paths.filter(path => !strokes.includes(path)), plain.paths);
    for (const glyph of actual.glyphs.filter(g => g.unicode.trim())) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const lines = strokes.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - size / 2;
      });
      assert.equal(lines.length, glyph.unicode === "H" ? 2 : 0, `${face} ${glyph.unicode}`);
      if (lines.length) assert.deepEqual(lines.map(path => Math.round((glyph.baselineY - (path.segments[0] as {y: number}).y) * 1000) / 1000), offsets);
      for (const line of lines) {
        assert.equal(line.strokeWidth, width);
        assert.deepEqual(Object.values(line.strokeColor!).map(n => Math.round(n * 255)), [18, 171, 205]);
      }
    }
  }
});

// Recorded Matbee LibreOffice WASM 2.7.2 single-underline intervals in regional stories.
// Exercise representative spacing/size/text pairs in each renderer, with wrapper smoke cases.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of regions.filter(sample => route === "command" || route === "sync" || sample.story === (route === "file" ? "table" : "header") && sample.text === "HHHH" && sample.spacing === -40))
it(`matches regional ${sample.story} ${sample.size}pt ${sample.text} tracking ${sample.spacing} (${route})`, async () => {
  const entries = readZipArchiveEntries(await referenceInput(sample.story, "single", sample.spacing));
  const part = sample.story === "table" ? "word/document.xml" : `word/${sample.story}-script.xml`;
  // Keep the story portion boundary in the undecorated control.
  const xml = new TextDecoder().decode(entries.get(part)).replace(`<w:spacing w:val="${sample.spacing}"/><w:sz w:val="24"/>`, `<w:spacing w:val="${sample.spacing}"/><w:sz w:val="${sample.size * 2}"/>`).replace("HHHH", sample.text).replace('<w:u w:val="single"/>', sample.story === "table" ? '<w:u w:val="single"/>' : '<w:position w:val="0"/><w:u w:val="single"/>');
  entries.set(part, new TextEncoder().encode(xml));
  const actual = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  entries.set(part, new TextEncoder().encode(xml.replace('<w:u w:val="single"/>', '<w:u w:val="none"/>')));
  const plain = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  assert.deepEqual(layout(actual), layout(plain), "decorations preserve all glyph positions, fonts, sizes and colors");
  const strokes = actual.paths.filter(p => Math.abs(p.strokeWidth! - sample.width) < 0.001);
  assert.ok(strokes.length);
  assert.deepEqual(actual.paths.filter(p => !strokes.includes(p)), plain.paths);
  const spans = strokes.map(path => {
    const start = path.segments[0], end = path.segments.at(-1);
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.ok(Math.abs(792 - start.y - sample.y) < 0.001);
    assert.equal(path.lineCap ?? 0, 0);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    return [start.x, end.x] as const;
  }).sort((a, b) => a[0] - b[0]);
  assert.ok(Math.abs(spans[0]![0] - sample.start) < 0.15);
  let right = spans[0]![1];
  for (const [left, end] of spans.slice(1)) {
    assert.ok(left <= right + 0.001, `underline gap ${right}..${left}`);
    right = Math.max(right, end);
  }
  assert.ok(Math.abs(right - sample.end) < 0.15, `endpoint ${right}, expected ${sample.end}`);
});

for (const route of ["command", "sync"] as const)
for (const story of ["table", "header", "footer"] as const)
for (const style of ["single", "double"])
it(`joins ${style} negative tracking across regional run boundaries in ${story} (${route})`, async () => {
  // Portions must share paint properties to continue negative tracking.
  const properties = font("Arial", 12) + '<w:spacing w:val="-40"/>';
  const content = (underline: string) => run("Before ", font("Arial", 12))
    + run("HH", properties + `<w:u w:val="${underline}"/><w:highlight w:val="yellow"/>`)
    + run(" HH", properties + `<w:u w:val="${underline}"/><w:highlight w:val="yellow"/>`)
    + run(" After", font("Arial", 12));
  const actual = await convert(fixture(story, content(style)), route);
  const plain = await convert(fixture(story, content("none")), route);
  assert.deepEqual(layout(actual), layout(plain));
  const strokes = actual.paths.filter(path => path.strokeWidth === (style === "single" ? 0.6 : 0.4));
  assert.deepEqual(actual.paths.filter(path => !strokes.includes(path)), plain.paths);
  const spans = strokes.map(stroke => {
    const start = stroke.segments[0], end = stroke.segments.at(-1);
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    return {left: start.x, right: end.x, y: start.y};
  });
  const levels = new Set(spans.map(span => span.y));
  assert.equal(levels.size, style === "single" ? 1 : 2);
  const glyphs = actual.glyphs.filter(glyph => glyph.unicode === "H");
  for (const y of levels) {
    const line = spans.filter(span => span.y === y).sort((a, b) => a.left - b.left);
    assert.ok(line[0]!.left <= glyphs[0]!.matrix[4]);
    assert.ok(line.at(-1)!.right > glyphs.at(-1)!.matrix[4]);
    for (let index = 1; index < line.length; index++)
      assert.ok(Math.abs(line[index - 1]!.right - line[index]!.left) < 0.001, "continuous underline across XML runs");
  }
});

// Recorded visible intervals from the same WASM reference as the terminal cases.
// Hard-blank portions retain their own advances and full decoration extents.
for (const route of ["command", "file", "async", "sync"] as const)
for (const story of new Set(compositions.map(sample => sample.story)))
for (const variant of new Set(compositions.filter(sample => sample.story === story).map(sample => sample.variant)))
if (route === "command" || route === "sync" || (route === "file" ? story === "body" && variant === "arial" : story === "footnote" && variant === "nbsp"))
it(`joins tracked fragments in ${story} ${variant} (${route})`, async () => {
  let plain: Awaited<ReturnType<typeof convert>> | undefined;
  for (const sample of compositions.filter(sample => sample.story === story && sample.variant === variant)) {
    const entries = readZipArchiveEntries(await referenceInput(sample.story, sample.style, -20));
    const part = sample.story === "body" ? "word/document.xml" : `word/${sample.story}s.xml`;
    const properties = font(sample.family, sample.size);
    const xml = new TextDecoder().decode(entries.get(part)).replace('<w:spacing w:val="-20"/>', `<w:spacing w:val="-20"/>${properties}`).replace("HHHH", sample.variant === "nbsp" ? "HH\u00a0HH" : "HH HH");
    entries.set(part, new TextEncoder().encode(xml));
    const actual = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
    entries.set(part, new TextEncoder().encode(xml.replace(`<w:u w:val="${sample.style}"/>`, '<w:u w:val="none"/>')));
    plain ??= await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
    assert.deepEqual(layout(actual), layout(plain));
    const strokes = actual.paths.filter(p => sample.lines.some(line => Math.abs(p.strokeWidth! - line.width) < 0.001));
    assert.deepEqual(actual.paths.filter(p => !strokes.includes(p)), plain.paths, "note separators preserved");
    for (const expected of sample.lines) {
      const intervals = strokes.flatMap(path => {
        const start = path.segments[0], end = path.segments.at(-1);
        if (start?.kind !== "move" || end?.kind !== "line" || Math.abs(792 - start.y - expected.y) > 0.001) return [];
        assert.equal(start.y, end.y);
        assert.equal(path.lineCap ?? 0, 0);
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
        return [[start.x, end.x]];
      }).sort((a, b) => a[0]! - b[0]!);
      assert.ok(intervals.length);
      assert.ok(Math.abs(intervals[0]![0]! - expected.start) < 0.15);
      let right = intervals[0]![1]!;
      for (const [start, end] of intervals.slice(1)) {
        assert.ok(start! <= right + 0.001, `underline gap ${right}..${start}`);
        right = Math.max(right, end!);
      }
      assert.ok(Math.abs(right - expected.end) < 0.15, `endpoint ${right}, expected ${expected.end}`);
    }
  }
});
// LibreOffice WASM 24.8.8 / converter 2.7.2, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Endpoints include effective clipping: positive-tracking hidden tails are excluded.
for (const story of new Set(measurements.map(sample => sample.story)))
for (const spacing of new Set(measurements.map(sample => sample.spacing)))
it(`matches visible ${story} tracking ${spacing}`, async () => {
  let plain: Awaited<ReturnType<typeof convert>> | undefined;
  for (const sample of measurements.filter(sample => sample.story === story && sample.spacing === spacing)) {
    const actual = await convert(await referenceInput(sample.story, sample.style, sample.spacing), "command");
    plain ??= await convert(await referenceInput(sample.story, "none", sample.spacing), "command");
    const painted = layout(actual), control = layout(plain);
    assert.equal(painted.length, control.length);
    // Underline boundaries restore full font advances; permit only sub-twip
    // x rounding here. The recorded glyph origins below remain the oracle.
    painted.forEach((glyph, index) => {
      assert.ok(Math.abs(glyph.matrix[4]! - control[index]!.matrix[4]!) < 0.05);
      control[index]!.matrix[4] = glyph.matrix[4]!;
    });
    assert.deepEqual(painted, control);
    const strokes = actual.paths.filter(p => p.strokeWidth === (sample.style === "single" ? 0.6 : 0.4));
    assert.equal(strokes.length, sample.style === "single" ? 1 : 2);
    for (const [index, path] of strokes.entries()) {
      const start = path.segments[0], end = path.segments.at(-1);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(end.x - sample.end) < 0.15, `endpoint ${end.x}, expected ${sample.end}`);
      assert.equal(start.y, end.y);
      const baseline = actual.glyphs.find(g => g.unicode === "H")!.baselineY;
      assert.ok(Math.abs(baseline - start.y - (sample.style === "single" ? 1.3 : [0.9, 2.2][index]!)) < 0.001);
      assert.equal(path.lineCap ?? 0, 0);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    }
    assert.deepEqual(actual.paths.filter(p => !strokes.includes(p)), plain.paths, "note separators preserved");
    for (const [i, glyph] of actual.glyphs.filter(g => g.unicode === "H").entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - sample.glyphs[i]![0]!) < 0.15);
      assert.ok(Math.abs(792 - glyph.baselineY - sample.glyphs[i]![1]!) < 0.001);
    }
  }
});
for (const route of ["sync", "async", "file"] as const)
for (const story of route === "sync" ? ["body", "footnote", "endnote"] as const : route === "file" ? ["body"] as const : ["footnote"] as const)
for (const style of route === "sync" ? ["single", "double"] as const : route === "file" ? ["single"] as const : ["double"] as const)
it(`paints terminal tracking through ${route}: ${story} ${style}`, async () => {
  const actual = await convert(await referenceInput(story, style, -40), route);
  const expected = measurements.find(m => m.story === story && m.style === style && m.spacing === -40)!;
  const ends = actual.paths.filter(p => p.strokeWidth === (style === "single" ? 0.6 : 0.4)).flatMap(p => p.segments.flatMap(s => s.kind === "line" ? [s.x] : []));
  assert.ok(ends.length);
  assert.ok(Math.abs(Math.max(...ends) - expected.end) < 0.15);
});

for (const route of ["command", "sync"] as const)
for (const [story, family, size, face] of [
  ["body", "Arial", 12, ""], ["footnote", "Times New Roman", 24, "<w:b/>"], ["endnote", "Courier New", 12, "<w:i/>"],
  ["table", "Arial", 12, ""], ["header", "Times New Roman", 24, "<w:b/>"], ["footer", "Courier New", 12, "<w:i/>"]
] as const)
it(`preserves ${family} ${size}pt layout, spaces and resets in ${story} (${route})`, async () => {
  const regional = story === "table" || story === "header" || story === "footer";
  const properties = font(family, size) + face + '<w:spacing w:val="-40"/><w:color w:val="0000FF"/><w:highlight w:val="yellow"/><w:strike/><w:bdr w:val="single" w:sz="4"/>';
  const content = (underline: string) => run("Before ", font(family, size))
    + run(regional ? "HH HH HH HH HH HH HH HH" : "HH\u00a0HH HH HH HH HH HH HH", properties + `<w:u w:val="${underline}" w:color="12ABCD"/>`)
    + run("reset", font(family, size) + '<w:rStyle w:val="Underlined"/><w:u w:val="none"/>')
    + run(" after", font(family, size));
  const definitions = '<w:style w:type="character" w:styleId="Underlined"><w:name w:val="Underlined"/><w:rPr><w:u w:val="double"/></w:rPr></w:style>';
  const plain = await convert(fixture(story, content("none"), definitions, "", 5400), route);
  for (const style of story === "table" ? ["single", "double", "words"] : ["single", "double"]) {
    const actual = await convert(fixture(story, content(style), definitions, "", 5400), route);
    assert.deepEqual(layout(actual), layout(plain), "glyphs and adjacent unstyled text do not move");
    const strokes = actual.paths.filter(p => p.strokeColor && Math.abs(p.strokeColor.g * 255 - 171) < 0.001);
    assert.ok(strokes.length);
    assert.deepEqual(actual.paths.filter(p => !strokes.includes(p)), plain.paths, "backgrounds, borders, strike-through and note rules do not change");
    const lines = new Map<number, typeof actual.glyphs>();
    for (const glyph of actual.glyphs.filter(g => g.unicode === "H")) lines.set(glyph.baselineY, [...lines.get(glyph.baselineY) ?? [], glyph]);
    assert.ok(lines.size > 1, "exercise wrapped lines");
    for (const [baseline, glyphs] of lines) {
      const ends = strokes.flatMap(p => p.segments.flatMap(s => s.kind === "line" && s.y < baseline && baseline - s.y < size * 0.3 ? [s.x] : []));
      const last = glyphs.at(-1)!;
      assert.ok(ends.length && Math.max(...ends) <= 198, "wrapped underline stays inside the text area");
      if (baseline === [...lines.keys()].at(-1)) {
        if (story === "body") {
          assert.ok(Math.abs(Math.max(...ends) - (last.matrix[4] - 0.1 + last.advanceWidth - 2)) < 0.03);
        } else {
          // Full layout widths, including terminal contracted tracking, are
          // independent of quantized glyph origins. These are the selected
          // faces' 1000-unit H/space advances, scaled to the authored size.
          const first = glyphs[0]!;
          const text = actual.glyphs.slice(actual.glyphs.indexOf(first), actual.glyphs.indexOf(last) + 1);
          const h = family === "Courier New" ? 7.2 : family === "Arial" ? 8.664 : 18.672;
          const space = family === "Courier New" ? 7.2 : family === "Arial" ? 3.336 : 6;
          const tracking = Math.trunc(-2 / size * 1000) * size / 1000;
          const right = first.matrix[4] - (story === "header" || story === "footer" ? 0 : 0.1) + text.reduce((width, glyph) => width + (glyph.unicode.trim() ? h : space) + tracking, 0);
          assert.ok(Math.abs(Math.max(...ends) - right) < 0.001, `terminal layout extent in ${style}`);
        }
      }
    }
    const intervals = new Map<number, number[][]>();
    for (const path of strokes) {
      assert.equal(path.lineCap ?? 0, 0);
      assert.deepEqual(Object.values(path.strokeColor!).map(n => Math.round(n * 255)), [18, 171, 205]);
      const start = path.segments[0], end = path.segments.at(-1);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const key = Math.round(start.y * 1000);
      intervals.set(key, [...intervals.get(key) ?? [], [start.x, end.x]]);
    }
    for (const spans of intervals.values()) {
      spans.sort((a, b) => a[0]! - b[0]!);
      let right = spans[0]![1]!;
      for (const [start, end] of spans.slice(1)) {
        if (style === "words") assert.ok(start! > right, `word underlines leave a gap ${right}..${start}`);
        else assert.ok(start! <= right + 0.001, `wrapped underline gap ${right}..${start}`);
        right = Math.max(right, end!);
      }
    }
  }
});

for (const story of ["body", "footnote", "endnote", "table", "header", "footer"] as const)
for (const style of story === "header" || story === "footer" ? ["double", "words"] : ["double"])
for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps tracked ${story} ${style} source and sentinel output intact on ${failure}`, async t => {
  const regional = story === "table" || story === "header" || story === "footer";
  const fs = createMemoryFuseFileSystem(), input = fixture(story, run(regional ? "HH HH" : "HH\u00a0HH", `<w:u w:val="${style}"/><w:spacing w:val="-40"/>`)), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const used = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write, close = PagedStorage.prototype.close;
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) { await close.call(this); closed.add(this); });
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) { used.add(this); assert.ok(size <= 16384); return read.call(this, position, size); });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) { used.add(this); assert.ok(bytes.length <= 16384); return write.call(this, position, bytes); });
  const controller = new AbortController(), append = RetainedPdf.prototype.append;
  let painted = false;
  if (failure === "cancellation") t.mock.method(RetainedPdf.prototype, "append", async function(this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.includes(" l") && value.includes(" RG")) { painted = true; controller.abort(); }
    await append.call(this, value);
  });
  try {
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancellation" ? {name: "AbortError"} : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    if (failure === "cancellation") assert.ok(painted);
    for (const storage of used) assert.ok(closed.has(storage), "temporary backing closes on failure");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
