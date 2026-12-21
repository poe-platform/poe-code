import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import colorOrigins from "./fixtures/docx-body-color-kerning.json" with {type: "json"};
import {docxBidiText} from "./docx-bidi.js";
import {drawDocxBidiLine} from "./docx-bidi-pdf.js";
import type {DocBlock} from "./html.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(family: string, underline: string, text: string | {text: string; underline: string; color?: string | undefined; underlineColor?: string | undefined}[] = "HH\u00a0HH", color = "000000", kerning: "off" | "on" | "absent" | "no defaults" = "absent") {
  const kern = kerning === "off" || kerning === "on" ? `<w:kern w:val="${kerning === "off" ? 0 : 2}"/>` : "";
  const runs = (typeof text === "string" ? [{text, underline}] : text).map(run => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}" w:eastAsia="${family}" w:cs="${family}"/>${kern}<w:spacing w:val="0"/><w:sz w:val="24"/><w:color w:val="${run.color ?? color}"/><w:u w:val="${run.underline}"${run.underlineColor ? ` w:color="${run.underlineColor}"` : ""}/></w:rPr><w:t xml:space="preserve">${run.text}</w:t></w:r>`).join("");
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${kerning === "no defaults" ? "" : '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'}<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="left"/></w:pPr>${runs}</w:p><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Second body paragraph.</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`)
  });
}

async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input]]), args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
    fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).width, 612);
    assert.equal(pdf.getPage(0).height, 792);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Foreground glyphs and underline paths recorded from Matbee 2.7.2,
// LibreOfficeDev 24.8.8.0.0 Emscripten, explicit untracked 12pt DOCX body.
// The raw PDF paths agree for kerning on/off/absent and Arial without docDefaults.
// Invisible DrawStretchText blanks are not foreground glyphs.
const references = [
  {family: "Arial", font: "LiberationSans", baseline: 708.75, glyphs: [90.1, 98.764, 107.45, 110.8, 119.464], spans: [[90, 107.3], [107.35, 110.65], [110.7, 128]], single: [1.3], double: [0.9, 2.2], widths: [0.6, 0.4], ordinaryWidth: 38},
  {family: "Times New Roman", font: "LiberationSerif", baseline: 708.8, glyphs: [90.1, 98.764, 107.45, 110.45, 119.114], spans: [[90, 107.3], [107.35, 110.35], [110.35, 127.65]], single: [1.4], double: [1, 2.3], widths: [0.7, 0.4], ordinaryWidth: 37.6},
  {family: "Courier New", font: "LiberationMono", baseline: 710, glyphs: [90.1, 97.3, 104.5, 111.7, 118.9], spans: [[90, 104.4], [104.4, 111.6], [111.6, 126]], single: [1.9], double: [1.4, 2.9], widths: [0.8, 0.5], ordinaryWidth: 36}
];
const round = (value: number) => +value.toFixed(6);
const glyphs = (page: Awaited<ReturnType<typeof convert>>) => page.glyphs.map(glyph => ({text: glyph.unicode, font: glyph.fontName,
  size: glyph.fontSize, color: glyph.color, matrix: glyph.matrix.map(round), baseline: round(glyph.baselineY), advance: round(glyph.advanceWidth)}));

for (const route of ["command", "sync"] as const) for (const reference of references)
for (const kerning of ["off", "on", "absent", ...(reference.family === "Arial" ? ["no defaults"] as const : [])] as const)
it(`preserves recorded ${reference.family} NBSP body underline portions, kerning ${kerning} (${route})`, async () => {
  const plain = await convert(document(reference.family, "none", "HH\u00a0HH", "000000", kerning), route);
  assert.equal(plain.paths.length, 0);
  assert.equal(plain.glyphs.map(g => g.unicode).join(""), "HH\u00a0HHSecond body paragraph.");
  assert.deepEqual(plain.glyphs.slice(0, 5).map(g => round(g.matrix[4])), reference.glyphs);
  assert.ok(plain.glyphs.slice(0, 5).every(g => g.fontName.endsWith(reference.font) && g.fontSize === 12 && round(g.baselineY) === reference.baseline));
  for (const kind of ["single", "double"] as const) {
    const page = await convert(document(reference.family, kind, "HH\u00a0HH", "000000", kerning), route);
    assert.deepEqual(glyphs(page), glyphs(plain), "all text, fonts, color, baseline and positions survive decoration");
    assert.deepEqual(page.paths.map(path => {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      assert.equal(path.strokeWidth, reference.widths[kind === "single" ? 0 : 1]);
      assert.deepEqual(path.strokeMatrix?.map(round), [1, 0, 0, 1, round(start.x), reference.baseline], "serialize relative to the existing baseline");
      return [round(start.x), round(end.x), round(reference.baseline - start.y)];
    }), reference.spans.flatMap(([left, right]) => reference[kind].map(offset => [left, right, offset])));
  }
});

for (const route of ["command", "sync"] as const) for (const reference of references)
it(`keeps ${reference.family} ordinary-space underline continuous (${route})`, async () => {
  const plain = await convert(document(reference.family, "none", "HH HH", "0033CC"), route);
  for (const kind of ["single", "double"] as const) {
    const page = await convert(document(reference.family, kind, "HH HH", "0033CC"), route);
    assert.deepEqual(glyphs(page), glyphs(plain));
    assert.equal(page.paths.length, kind === "single" ? 1 : 2);
    for (const path of page.paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.x, 90.1);
      assert.equal(round(end.x - start.x), reference.ordinaryWidth);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0.2, b: 0.8});
    }
  }
});

// Recorded common-font selections retain one paint portion per NBSP, even
// when text or underline color changes. Equivalent runs and underline-off
// blanks control selection boundaries independently of color ownership.
for (const route of ["command", "sync"] as const) for (const reference of references)
for (const kind of ["single", "double"] as const)
for (const boundary of ["text color", "underline color", "equivalent", "plain blank"] as const)
it(`preserves recorded ${reference.family} ${kind} NBSP ${boundary} boundaries (${route})`, async () => {
  const runs = [
    {text: "HH", underline: kind},
    {text: "\u00a0", underline: boundary === "plain blank" ? "none" : kind},
    {text: "HH", underline: kind, color: boundary === "text color" ? "FF0000" : undefined,
      underlineColor: boundary === "underline color" ? "FF0000" : undefined}
  ];
  const plain = await convert(document(reference.family, "none", runs.map(run => ({...run, underline: "none"}))), route);
  const page = await convert(document(reference.family, kind, runs), route);
  assert.deepEqual(glyphs(page), glyphs(plain), "paint boundaries preserve every glyph and its ownership");
  assert.deepEqual(page.glyphs.slice(0, 5).map(g => round(g.matrix[4])), reference.glyphs);
  assert.deepEqual(page.glyphs.slice(0, 5).map(g => g.color), [0, 1, 2, 3, 4].map(index =>
    ({r: boundary === "text color" && index >= 3 ? 1 : 0, g: 0, b: 0})));
  const spans = boundary === "plain blank" ? [reference.spans[0]!, reference.spans[2]!].map(([left, right]) => [left! + 0.1, right! + 0.1]) : reference.spans;
  assert.deepEqual(page.paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.equal(path.strokeWidth, reference.widths[kind === "single" ? 0 : 1]);
    return [round(start.x), round(end.x), round(reference.baseline - start.y), path.strokeColor];
  }), spans.flatMap(([left, right], index) => reference[kind].map(offset => [round(left!), round(right!), offset,
    {r: (boundary === "text color" || boundary === "underline color") && index === 2 ? 1 : 0, g: 0, b: 0}])));
});

for (const kerning of ["off", "on"] as const)
for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`keeps NBSP body source and existing PDF atomic on ${failure}, kerning ${kerning}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document("Arial", "double", [{text: "HH\u00a0", underline: "double"}, {text: "HH", underline: "double", color: "FF0000"}], "000000", kerning), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    if (failure === "cancel publication") fs.publish = async (...args) => {controller.abort(); return publish(...args);};
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    failure === "input limit" ? /limit/i : failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

// These boundaries deliberately retain their existing per-glyph paint. Common
// NBSP color portions must not opt font, size, script or rotated runs into it.
for (const [name, change] of Object.entries({
  font: {fontFamily: "Times New Roman"}, size: {size: 18}, underline: {underline: 0},
  scale: {horizontalScale: 80}, script: {verticalAlign: "superscript"}, rotation: {rotation: true}
} satisfies Record<string, Partial<NonNullable<DocBlock["styles"]>[number]>>))
it(`retains NBSP underline paint and layout at a real ${name} boundary`, () => {
  type Style = NonNullable<DocBlock["styles"]>[number] & {length: number};
  const texts = ["AV\u00a0", "To", "\u00a0AV"], styles: Style[] = [];
  let start = 0;
  for (const [index, text] of texts.entries()) {
    const length = encode(text).length;
    styles.push({start, end: start + length, length, fontFamily: "Arial", size: 12, bold: false, italic: false,
      autoKerning: true, underline: 1, color: index === 1 ? "FF0000" : "000000", ...(index === 1 ? change : {})});
    start += length;
  }
  const paragraph = docxBidiText(texts.join(""), styles, false, new AbortController().signal)!;
  const line = paragraph.line(0, start), before = line.glyphs.map(g => [g.x, g.y, g.advance]);
  const doc = PdfDocument.create(), control = doc.addPage(), page = doc.addPage();
  drawDocxBidiLine(doc, control, line, 90, 700, 12, 0.1);
  drawDocxBidiLine(doc, page, line, 90, 700, 12, 0.1, true);
  assert.deepEqual(page.evaluateDisplayList().paths, control.evaluateDisplayList().paths, "retain the existing fallback decoration");
  assert.deepEqual(line.glyphs.map(g => [g.x, g.y, g.advance]), before, "paint never alters fitting or glyph advances");
});

for (const route of ["command", "sync"] as const)
it(`keeps colored text portions continuous over ordinary spaces beside NBSP (${route})`, async () => {
  const text = "HH HH\u00a0HH HH", color = "0033CC";
  const plain = await convert(document("Arial", "none", text, color), route);
  const page = await convert(document("Arial", "double", text, color), route);
  assert.deepEqual(glyphs(page), glyphs(plain));
  assert.equal(page.paths.length, 6, "ordinary spaces remain in their text portions; only NBSP splits decoration");
  for (const path of page.paths) assert.deepEqual(path.strokeColor, {r: 0, g: 0.2, b: 0.8});
  const spans = page.paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    return [round(start.x), round(end.x - start.x)];
  });
  // The ordinary-space control's complete text width is retained on each side.
  assert.deepEqual(spans.map(([, width]) => width), [38, 38, 3.3, 3.3, 38, 38]);
  assert.equal(spans[0]![0], 90);
  assert.equal(spans[2]![0], 128);
  assert.equal(spans[4]![0], 131.35);
});

// Recorded WASM controls where completed twip widths differ from physical spans.
// An underlined hardblank selects the common font; an underline-off hardblank
// leaves isolated words. Ordinary spaces retain one physical text portion.
const roundingReferences = [
  {family: "Arial", word: "mm", spans: [[90, 110], [110, 113.3], [113.35, 133.35]], isolated: [[90.1, 110], [113.45, 133.35]], ordinary: [[90.1, 133.4]], glyphs: [90.1, 100.096, 110.1, 113.45, 123.446]},
  {family: "Arial", word: "nnnn", spans: [[90, 116.7], [116.7, 120], [120.05, 146.75]], isolated: [[90.1, 116.7], [120.15, 146.75]], ordinary: [[90.1, 146.8]], glyphs: [90.1, 96.772, 103.444, 110.116, 116.8, 120.15, 126.822, 133.494, 140.166]},
  {family: "Times New Roman", word: "WWW", spans: [[90, 124], [124, 127], [127, 161]], isolated: [[90.1, 124], [127.1, 161]], ordinary: [[90.1, 161]], glyphs: [90.1, 101.416, 112.732, 124.1, 127.1, 138.416, 149.732]}
];
for (const route of ["command", "sync"] as const) for (const reference of roundingReferences)
for (const kind of ["single", "double"] as const) for (const layout of ["uniform", "equivalent", "plain blank", "ordinary"] as const)
it(`preserves recorded ${reference.family} ${reference.word} ${layout} ${kind} widths (${route})`, async () => {
  const metrics = references.find(value => value.family === reference.family)!;
  const text = reference.word + (layout === "ordinary" ? " " : "\u00a0") + reference.word;
  const plain = await convert(document(reference.family, "none", text), route);
  const page = await convert(document(reference.family, kind, layout === "uniform" || layout === "ordinary" ? text : [
    {text: reference.word, underline: kind}, {text: "\u00a0", underline: layout === "plain blank" ? "none" : kind}, {text: reference.word, underline: kind}
  ]), route);
  assert.deepEqual(glyphs(page), glyphs(plain), "decoration preserves every glyph, font, size, color, position and baseline");
  if (layout !== "ordinary") assert.deepEqual(page.glyphs.slice(0, text.length).map(g => round(g.matrix[4])), reference.glyphs);
  assert.ok(page.glyphs.slice(0, text.length).every(g => g.fontName.endsWith(metrics.font) && g.fontSize === 12 && round(g.baselineY) === metrics.baseline));
  const spans = layout === "plain blank" ? reference.isolated : layout === "ordinary" ? reference.ordinary : reference.spans;
  assert.deepEqual(page.paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    assert.equal(path.strokeWidth, metrics.widths[kind === "single" ? 0 : 1]);
    assert.deepEqual(path.strokeMatrix?.map(round), [1, 0, 0, 1, round(start.x), metrics.baseline]);
    return [round(start.x), round(end.x), round(metrics.baseline - start.y)];
  }), spans.flatMap(([left, right]) => metrics[kind].map(offset => [left, right, offset])));
});

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten common
// portions with real pairs: black AVAV+NBSP, red ToTo, black NBSP+AVAV.
const pairSpans = [
  [[90, 119.3], [119.35, 122.65], [122.7, 148], [148.05, 151.35], [151.4, 180.7]],
  [[90, 120], [120, 123], [123, 148], [148, 151], [151, 181]]
];
for (const route of ["command", "sync"] as const) for (const family of ["Arial", "Times New Roman"])
for (const kind of ["single", "double"] as const)
for (const colored of [false, true])
it(`keeps real pairs and equivalent runs in ${family} NBSP ${kind} portions, colored=${colored} (${route})`, async () => {
  const text = "AVAV\u00a0ToTo\u00a0AVAV";
  const runs = [{text: "AVAV\u00a0", underline: kind}, {text: "ToTo", underline: kind, color: colored ? "FF0000" : "000000"}, {text: "\u00a0AVAV", underline: kind}];
  const plainRuns = runs.map(run => ({...run, underline: "none"}));
  const plain = await convert(document(family, "none", plainRuns, "000000", "on"), route);
  const page = await convert(document(family, kind, runs, "000000", "on"), route);
  const split = await convert(document(family, kind, runs.flatMap(run => Array.from(run.text, text => ({...run, text}))), "000000", "on"), route);
  const off = await convert(document(family, kind, runs, "000000", "off"), route);
  assert.deepEqual(glyphs(page), glyphs(plain));
  assert.deepEqual(glyphs(split), glyphs(page));
  assert.deepEqual(split.paths, page.paths);
  assert.deepEqual(glyphs(off), glyphs(await convert(document(family, "none", plainRuns, "000000", "off"), route)));
  const recorded = colorOrigins.find(sample => sample.family === family && sample.colored === colored && sample.separator === "nbsp" && sample.repetitions === 1)!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), text + "Second body paragraph.");
  for (const [index, glyph] of page.glyphs.slice(0, text.length).entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - recorded.x[index]!) < 0.0001, `recorded glyph ${index} origin`);
    assert.ok(Math.abs(glyph.baselineY - recorded.baseline) < 0.0001);
  }
  const metrics = references.find(sample => sample.family === family)!;
  assert.deepEqual(page.paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.equal(path.strokeWidth, metrics.widths[kind === "single" ? 0 : 1]);
    assert.deepEqual(path.strokeMatrix?.map(round), [1, 0, 0, 1, round(start.x), metrics.baseline]);
    return [round(start.x), round(end.x), round(metrics.baseline - start.y), path.strokeColor];
  }), pairSpans[family === "Arial" ? 0 : 1]!.flatMap(([left, right], index) => metrics[kind].map(offset =>
    [left, right, offset, {r: colored && index === 2 ? 1 : 0, g: 0, b: 0}])));
  assert.ok(page.glyphs[1]!.matrix[4] < off.glyphs[1]!.matrix[4], "AV pair remains kerned");
  const widths = (value: typeof page) => value.paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    return round(end.x - start.x);
  });
  assert.ok(widths(page)[0]! < widths(off)[0]!, "common text width retains pair kerning");
});

for (const family of ["Arial", "Times New Roman"]) for (const kind of ["single", "double"] as const)
it(`completes internal text colors independently of hardblanks in ${family} ${kind}`, async () => {
  const runs = [
    {text: "AVAV\u00a0", color: "000000", underline: kind}, {text: "To", color: "00FF00", underline: kind},
    {text: "To", color: "0000FF", underline: kind}, {text: "\u00a0AVAV", color: "000000", underline: kind}
  ];
  const page = await convert(document(family, kind, runs, "000000", "on"), "sync");
  const plain = await convert(document(family, "none", runs.map(run => ({...run, underline: "none"})), "000000", "on"), "sync");
  const split = await convert(document(family, kind, runs.flatMap(run => [...run.text].map(text => ({...run, text}))), "000000", "on"), "sync");
  assert.deepEqual(glyphs(page), glyphs(plain));
  assert.deepEqual(split, page);
  assert.equal(page.paths.length, kind === "single" ? 6 : 12, "each text color and hardblank owns a completed portion");
  const command = await convert(document(family, kind, runs, "000000", "on"), "command");
  for (const [index, path] of page.paths.entries()) {
    const expected = command.paths[index]!;
    assert.deepEqual(path.strokeColor, expected.strokeColor);
    assert.equal(path.strokeWidth, expected.strokeWidth);
    assert.deepEqual(path.strokeMatrix?.map(round), expected.strokeMatrix?.map(round));
    assert.deepEqual(path.segments.map(segment => {
      assert.ok(segment.kind === "move" || segment.kind === "line");
      return [round(segment.x), round(segment.y)];
    }), expected.segments.map(segment => {
      assert.ok(segment.kind === "move" || segment.kind === "line");
      return [round(segment.x), round(segment.y)];
    }));
  }
});
