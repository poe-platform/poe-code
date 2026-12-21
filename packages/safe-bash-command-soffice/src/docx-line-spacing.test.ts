import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommands, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { docxLineAdvance, docxLineSpacing } from "./docx-line-spacing.js";

const routes = ["sync", "soffice"] as const;
type Route = typeof routes[number] | "bytes" | "file" | "libreoffice";
async function convert(input: Uint8Array, route: Route) {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommands().find(command => command.name === route)!.execute({command: route, cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal(stderr, "");
    assert.deepEqual(files.get("/input.docx"), input);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    const buffered = route === "sync" || route === "bytes";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered ? ["input.docx"] : ["input.docx", "input.pdf"]);
    const bytes = buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(bytes);
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs);
  } finally { await fs.destroy(); }
}
// These layout expectations use Helvetica 11pt and a 5pt paragraph gap.
const document = (body: string) => createStoredZipArchive({
  "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="w"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="100"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>'),
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)
});
const paragraph = (text: string, properties = "", runProperties = "") => `<w:p><w:pPr><w:widowControl w:val="0"/>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Helvetica"/>${runProperties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;

for (const route of ["bytes", "file", "libreoffice"] as const) it(`preserves multipage line spacing through the ${route} wrapper`, async () => {
  const input = document(paragraph("A</w:t><w:br/><w:t>B", '<w:spacing w:line="480"/>')
    + paragraph('C</w:t><w:br w:type="page"/><w:t>D</w:t><w:br/><w:t>E', '<w:spacing w:line="600" w:lineRule="atLeast"/>'));
  const actual = await convert(input, route), expected = await convert(input, "soffice");
  assert.equal(actual.length, 2);
  assert.equal(expected.length, 2);
  assert.equal(actual.flat().map(glyph => glyph.unicode).join(""), "ABCDE");
  assert.deepEqual(actual, expected);
});

for (const route of routes) {
  for (const name of ["baseline", "double", "page-break"]) it(`preserves supplied DOCX line spacing and page-break control (${route}, ${name})`, async () => {
    const input = readFileSync(new URL(`./fixtures/line-spacing/${name}.docx`, import.meta.url));
    const pages = await convert(input, route);
    assert.equal(pages.length, name === "page-break" ? 2 : 1);
    const glyphs = pages.flat();
    assert.equal(glyphs.map(g => g.unicode).join(""), "Anchor beforeTarget paragraphContinuation lineAnchor after");
    const baselines = [0, 13, 29, 46].map(index => glyphs[index]!.baselineY);
    // The fixtures inherit Calibri (Carlito), 276/240 line spacing and 200 twips after each paragraph.
    // Carlito line height at 11pt rounds to 13.45pt in twips; 115% adds 40 whole twips, giving 15.45pt.
    // Compare unrounded distances so a baseline shift cannot flip a hundredth-point rounding tie.
    const expected = name === "page-break" ? [0, 0, 15.45, 40.9]
      : [0, 25.45, name === "double" ? 52.35 : 40.9, name === "double" ? 89.25 : 66.35];
    if (name === "page-break") {
      assert.equal(pages[0]!.map(g => g.unicode).join(""), "Anchor before");
    }
    baselines.forEach((y, index) => assert.ok(Math.abs(baselines[0]! - y - expected[index]!) < 0.002,
      `baseline ${index} offset ${baselines[0]! - y}, expected ${expected[index]}`));
    assert.ok(glyphs.every(g => g.fontSize === 11));
  });
  for (const [properties, advance] of [
    ["", 12.65], ["<w:spacing/>", 12.65], ['<w:spacing w:lineRule="auto"/>', 12.65],
    ['<w:spacing w:line="0" w:lineRule="auto"/>', 12.65], ['<w:spacing w:line="0"/>', 12.65],
    ['<w:spacing w:line="240" w:lineRule="auto"/>', 12.65],
    ['<w:spacing w:line="480" w:lineRule="auto"/>', 25.3],
    ['<w:spacing w:line="480"/>', 25.3], ['<w:spacing w:line="600" w:lineRule="atLeast"/>', 30], ['<w:spacing w:line="100" w:lineRule="atLeast"/>', 12.65], ['<w:spacing w:line="280" w:lineRule="exact"/>', 14], ['<w:spacing w:line="360" w:lineRule="auto"/>', 18.95]
  ] as const) it(`keeps neighboring paragraphs single-spaced (${route}, ${properties})`, async () => {
    const pages = await convert(document(paragraph("A</w:t><w:br/><w:t>B") + paragraph("T</w:t><w:br/><w:t>U", properties) + paragraph("C</w:t><w:br/><w:t>D")), route);
    assert.equal(pages.length, 1);
    const glyphs = pages[0]!;
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABTUCD");
    const offset = properties.includes('"atLeast"') ? Math.max(0, advance - 12.65) : properties.includes('"exact"') ? advance * 4 / 5 - 10.3 : 0;
    // The default 72pt top margin precedes the recorded 10.3pt Arial 11pt ascent.
    const expected = [709.7, 697.05, 679.4 - offset, 679.4 - advance - offset, 674.4 - 2 * advance, 661.75 - 2 * advance];
    glyphs.forEach((g, index) => assert.ok(Math.abs(g.baselineY - expected[index]!) < 0.002));
    assert.ok(glyphs.every(g => g.matrix[4] === 72.1));
  });
}

for (const route of ["sync", "soffice"] as const) {
  it(`double-spaces wrapped, blank, empty and sized lines (${route})`, async () => {
    const spacing = '<w:spacing w:line="480" w:lineRule="auto"/>';
    for (const [body, expected] of [
      [paragraph("word ".repeat(50), spacing), [25.3, 25.3]],
      [paragraph("A</w:t><w:br/><w:br/><w:t>B", spacing), [50.6]],
      [paragraph("A") + paragraph("", spacing) + paragraph("B"), [47.95]],
      [paragraph("A</w:t><w:br/><w:t>B", spacing, '<w:sz w:val="48"/>'), [55.2]]
    ] as const) {
      const pages = await convert(document(body), route);
      assert.equal(pages.length, 1);
      const baselines = [...new Set(pages[0]!.map(g => g.baselineY))];
      assert.deepEqual(baselines.slice(1).map((y, index) => Math.round((baselines[index]! - y) * 100) / 100), expected);
    }
  });
  it(`paginates double-spaced lines without losing text (${route})`, async () => {
    const body = paragraph("Filler").repeat(34) + paragraph("A</w:t><w:br/><w:t>B</w:t><w:br/><w:t>C", '<w:spacing w:before="380" w:line="480"/>') + paragraph("D</w:t><w:br/><w:t>E");
    const pages = await convert(document(body), route);
    assert.equal(pages.length, 2);
    assert.equal(pages.flat().map(g => g.unicode).join(""), "Filler".repeat(34) + "ABCDE");
    assert.deepEqual(pages[0]!.filter(g => "AB".includes(g.unicode)).map(g => Math.round(g.baselineY * 100) / 100), [95.6]);
    assert.deepEqual(pages[1]!.map(g => Math.round(g.baselineY * 100) / 100), [709.7, 684.4, 654.1, 641.45]);
  });
}

for (const attributes of ['w:line="0" w:lineRule="exact"', 'w:line="0" w:lineRule="atLeast"', 'w:line="-0"', 'w:line="+0"', 'w:line="-240" w:lineRule="exact"', 'w:line="-240" w:lineRule="atLeast"', 'w:line="-2147483648"', 'w:line="-24000"', 'w:line="NaN"', 'w:line="1.5"', 'w:line="1e3"', 'w:line="2147483648"', 'w:line="24000" w:lineRule="exact"', 'w:line="24000" w:lineRule="atLeast"', 'w:line="480" w:lineRule="unknown"', `w:line="${"1".repeat(65)}"`, 'w:line="24000"']) {
  for (const route of ["sync", "soffice"] as const) it(`rejects unsupported spacing atomically (${route}, ${attributes})`, async () => {
    const input = document(paragraph("A</w:t><w:br/><w:t>B", `<w:spacing ${attributes}/>`)), previous = Uint8Array.of(1, 2, 3);
    const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
      let stderr = "";
      const args = ["--convert-to", "pdf", "/input.docx"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommands()[0]!.execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.notEqual(result.exitCode, 0);
      assert.ok(("stderr" in result ? result.stderr : stderr).includes("DOCX line spacing"));
      assert.deepEqual(files.get("/input.docx"), input); assert.deepEqual(files.get("/input.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally { await fs.destroy(); }
  });
}

for (const spacing of ['w:line="-240" w:lineRule="auto"', 'w:line="0" w:lineRule="auto"', 'w:line="180"', 'w:line="480"', 'w:line="600" w:lineRule="atLeast"', 'w:line="360" w:lineRule="exact"'])
for (const failure of ["output limit", "cancellation"] as const) it(`preserves spaced source and output on ${failure} (${spacing})`, async () => {
  const input = document(paragraph("A</w:t><w:br/><w:t>B", `<w:spacing ${spacing}/>`)), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommands(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {})[0]!;
    await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

for (const spacing of ['w:line="480"', 'w:line="600" w:lineRule="atLeast"'])
for (const route of ["sync", "soffice"] as const) it(`keeps spacing after a page break within the paragraph (${route}, ${spacing})`, async () => {
  const pages = await convert(document(paragraph('A</w:t><w:br w:type="page"/><w:t>B</w:t><w:br/><w:t>C', `<w:spacing ${spacing}/>`)), route);
  assert.equal(pages.length, 2);
  assert.equal(pages.flat().map(g => g.unicode).join(""), "ABC");
  assert.deepEqual(pages[1]!.map(g => Math.round(g.baselineY * 100) / 100), spacing.includes("atLeast") ? [692.35, 662.35] : [709.7, 684.4]);
});

for (const route of routes) it(`honors the supplied atLeast minimum (${route})`, async () => {
  const pages = await convert(readFileSync(new URL("./fixtures/line-spacing/at-least.docx", import.meta.url)), route);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.map(g => g.unicode).join(""), "First lineSecond line");
  const baselines = [...new Set(pages[0]!.map(g => g.baselineY))];
  assert.equal(baselines.length, 2);
  assert.equal(baselines[0]! - baselines[1]!, 30);
});

for (const route of ["sync", "soffice"] as const) {
  for (const [rule, line, advance] of [["atLeast", 600, 41.4], ["exact", 600, 30], ["auto", 240, 41.4]] as const)
    it(`lets a 36pt font exceed minimum spacing but preserves ${rule} semantics (${route})`, async () => {
      const pages = await convert(document(paragraph("A</w:t><w:br/><w:t>B", `<w:spacing w:line="${line}" w:lineRule="${rule}"/>`, '<w:sz w:val="72"/>')), route);
      assert.equal(pages.length, 1);
      assert.equal(pages[0]!.map(g => g.unicode).join(""), "AB");
      assert.ok(pages[0]!.every(g => g.fontSize === 36));
      assert.ok(Math.abs(pages[0]![0]!.baselineY - pages[0]![1]!.baselineY - advance) < 0.002);
    });
  it(`paginates atLeast spacing without losing text (${route})`, async () => {
    const body = paragraph("Filler").repeat(34) + paragraph("A</w:t><w:br/><w:t>B</w:t><w:br/><w:t>C", '<w:spacing w:line="600" w:lineRule="atLeast"/>') + paragraph("D</w:t><w:br/><w:t>E");
    const pages = await convert(document(body), route);
    assert.equal(pages.length, 2);
    assert.equal(pages.flat().map(g => g.unicode).join(""), "Filler".repeat(34) + "ABCDE");
    assert.deepEqual(pages[0]!.filter(g => "AB".includes(g.unicode)).map(g => Math.round(g.baselineY * 100) / 100), [92.25]);
    assert.deepEqual(pages[1]!.map(g => Math.round(g.baselineY * 100) / 100), [692.35, 662.35, 644.7, 632.05]);
  });
}

// LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) oracle:
// Arial 11pt: 12.65pt single / 25.3pt double; Arial 24pt: 27.6pt single.
// Only fixture labels changed from "Line NN" to "LNN"; line counts and formatting are unchanged.
// Recorded metrics are retained; the LibreOffice oracle was not rerun for the shortened labels.
for (const route of ["sync", "bytes"] as const) for (const [name, advance, size, lines] of [
  ["11-240", 12.65, 11, 20], ["11-480", 25.3, 11, 20],
  ["24-240", 27.6, 24, 20], ["50-lines", 12.65, 11, 50]
] as const) it(`matches font-metric oracle (${route}, ${name})`, async () => {
  const pages = await convert(readFileSync(new URL(`./fixtures/line-spacing/line-metrics-${name}.docx`, import.meta.url)), route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!;
  assert.ok(glyphs.every(g => g.fontSize === size));
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.equal(baselines.length, lines);
  assert.equal(glyphs.map(g => g.unicode).join(""), Array.from({length: lines}, (_, index) => `L${String(index + 1).padStart(2, "0")}`).join(""));
  for (let index = 1; index < baselines.length; index++)
    assert.ok(Math.abs(baselines[index - 1]! - baselines[index]! - advance) < 0.051);
});

for (const route of ["sync", "soffice"] as const) {
  for (const family of ["Arial", "Times New Roman", "Courier New"])
  it(`uses resolved metrics for mixed sizes and ${family} (${route})`, async () => {
    const run = (size: number, text: string) => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/></w:rPr><w:t>${text}</w:t></w:r>`;
    const line = run(11, "small") + run(24, "LARGE");
    const pages = await convert(document(`<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${line}<w:r><w:br/></w:r>${line}</w:p>`), route);
    assert.equal(pages.length, 1);
    const glyphs = pages[0]!;
    assert.equal(glyphs.map(g => g.unicode).join(""), "smallLARGEsmallLARGE");
    assert.deepEqual([...new Set(glyphs.map(g => g.fontSize))], [11, 24]);
    // Liberation Sans/Serif hhea: 2355/2048 em; Mono: 2320/2048 em.
    const advance = family === "Courier New" ? 27.2 : 27.6;
    assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[10]!.baselineY - advance) < 0.002);
  });
}

// Actual LibreOffice WASM oracle: minimum height adds leading above the glyphs;
// exact height places the baseline at four fifths of the line box.
for (const route of ["sync", "soffice"] as const)
for (const inherited of [false, true])
for (const [rule, line, offset, advance] of [
  ["atLeast", 100, 0, 12.65], ["atLeast", 600, 17.35, 30],
  ["atLeast", 1200, 47.35, 60], ["exact", 600, 13.7, 30]
] as const) it(`places baselines inside ${rule} ${line} line boxes (${route}, inherited=${inherited})`, async () => {
  const spacing = `<w:spacing w:before="0" w:after="0" w:lineRule="${rule}" w:line="${line}"/>`;
  const properties = inherited ? '<w:pStyle w:val="Spaced"/>' : spacing;
  const body = paragraph("A</w:t><w:br/><w:t>B", properties)
    + paragraph("C</w:t><w:br/><w:t>D", properties)
    + paragraph('E</w:t><w:br w:type="page"/><w:t>F</w:t><w:br/><w:t>G', properties);
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Spaced"><w:pPr>${spacing}</w:pPr></w:style></w:styles>`)
  });
  const pages = await convert(input, route);
  assert.equal(pages.length, 2);
  assert.equal(pages.flat().map(g => g.unicode).join(""), "ABCDEFG");
  for (const [page, letters] of pages.entries()) letters.forEach((glyph, index) => {
    assert.ok(Math.abs(glyph.baselineY - (709.7 - offset - index * advance)) < 0.002,
      `page ${page}, ${glyph.unicode}: baseline ${glyph.baselineY}`);
  });
});

for (const route of ["sync", "soffice"] as const)
for (const [name, first, advance] of [
  ["auto", 82.3, 12.65], ["min5", 82.3, 12.65],
  ["min30", 99.65, 30], ["min60", 129.65, 60], ["exact30", 96, 30]
] as const) it(`matches supplied first-line WASM oracle (${route}, ${name})`, async () => {
  const pages = await convert(readFileSync(new URL(`./fixtures/line-spacing/first-line-${name}.docx`, import.meta.url)), route);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.map(g => g.unicode).join(""), "First lineSecond line");
  const baselines = [...new Set(pages[0]!.map(g => g.baselineY))];
  assert.equal(baselines.length, 2);
  // Font ascent and leading are rounded to twips independently.
  assert.ok(Math.abs(792 - baselines[0]! - first) <= 0.051);
  assert.ok(Math.abs(baselines[0]! - baselines[1]! - advance) < 0.002);
});

// Actual LibreOffice WASM 24.8.8 PDFs: Arial 12pt, zero paragraph gaps.
for (const [line, advance] of [[240, 13.8], [276, 15.85], [333, 19], [360, 20.7]] as const) {
  it(`quantizes proportional spacing in percent then twips (${line})`, () => {
    assert.equal(docxLineAdvance(13.8, docxLineSpacing(String(line), "auto")), advance);
  });
  for (const route of ["sync", "soffice"] as const) {
    it(`matches all ten supplied proportional baselines (${route}, ${line})`, async () => {
      const pages = await convert(readFileSync(new URL(`./fixtures/line-spacing/auto-${line}.docx`, import.meta.url)), route);
      assert.equal(pages.length, 1);
      assert.equal(pages[0]!.map(g => g.unicode).join(""), "Line".repeat(10));
      const baselines = [...new Set(pages[0]!.map(g => g.baselineY))];
      assert.equal(baselines.length, 10);
      baselines.forEach((y, index) => assert.ok(Math.abs(y - (708.75 - index * advance)) < 0.002,
        `line ${index + 1}: ${y}, expected ${708.75 - index * advance}`));
    });
    for (const inherited of [false, true]) it(`quantizes direct and inherited auto spacing (${route}, ${line}, ${inherited})`, async () => {
      const spacing = `<w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="auto"/>`;
      const properties = inherited ? '<w:pStyle w:val="Child"/>' : spacing;
      const body = paragraph("A</w:t><w:br/><w:t>B", properties, '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>').repeat(5);
      const input = createStoredZipArchive({
        "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`),
        "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="w"><w:style w:type="paragraph" w:styleId="Base"><w:pPr>${spacing}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`)
      });
      const pages = await convert(input, route);
      assert.equal(pages.length, 1);
      assert.equal(pages[0]!.map(g => g.unicode).join(""), "AB".repeat(5));
      pages[0]!.forEach((glyph, index) => assert.ok(Math.abs(pages[0]![0]!.baselineY - glyph.baselineY - index * advance) < 0.002));
    });
  }
}

it("preserves exact/minimum spacing and rounds only proportional extra height", () => {
  assert.equal(docxLineAdvance(12.65, {line: 180, rule: "auto"}), 9.5);
  assert.equal(docxLineAdvance(12.65, {line: 360, rule: "auto"}), 18.95);
  assert.equal(docxLineAdvance(13.8, {line: 333, rule: "exact"}), 16.65);
  assert.equal(docxLineAdvance(13.8, {line: 333, rule: "atLeast"}), 16.65);
  assert.equal(docxLineAdvance(13.8, {line: 100, rule: "atLeast"}), 13.8);
});

for (const route of ["sync", "soffice"] as const) it(`fits quantized wrapped lines at the page boundary (${route})`, async () => {
  const body = paragraph(Array(36).fill("Line").join(" "), '<w:widowControl w:val="0"/><w:spacing w:before="0" w:after="0" w:line="333"/>', '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>')
    + '<w:sectPr><w:pgSz w:w="3360" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1200" w:left="1440" w:right="1440"/></w:sectPr>';
  const pages = await convert(document(body), route);
  assert.equal(pages.length, 2);
  // The 35th baseline is 62.75pt: its 2.55pt font descent fits above
  // the 60pt bottom margin. A synthetic 3pt descent rejected that line.
  assert.deepEqual(pages.map(glyphs => glyphs.map(g => g.unicode).join("")), ["Line".repeat(35), "Line"]);
  assert.ok(pages[0]!.at(-1)!.baselineY - 2.55 >= 60);
  for (const glyphs of pages) {
    const baselines = [...new Set(glyphs.map(g => g.baselineY))];
    baselines.forEach((y, index) => assert.ok(Math.abs(y - (708.75 - index * 19)) < 0.002));
  }
});

// Writer combines the tallest ascent and deepest descent on each wrapped line.
// Arial 12pt contributes 11.25pt above the baseline, Courier contributes 3.6pt below.
for (const route of ["sync", "soffice"] as const)
for (const wrap of [false, true])
for (const [rule, line, advance] of [
  ["auto", 240, 14.85], ["auto", 360, 21.75],
  ["atLeast", 100, 14.85], ["atLeast", 600, 30], ["exact", 280, 14]
] as const) it(`combines ordinary mixed-family line portions (${route}, wrap=${wrap}, ${rule} ${line})`, async () => {
  const run = (text: string, family: string) => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="24"/><w:color w:val="A02030"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const body = `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:lineRule="${rule}" w:line="${line}"/></w:pPr>`
    + run("A", "Arial") + run("B", "Courier New")
    + (wrap ? run(" ", "Arial") : "<w:r><w:br/></w:r>")
    + run("A", "Arial") + run("B", "Courier New") + "</w:p>"
    + '<w:sectPr><w:pgSz w:w="3260" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr>';
  const pages = await convert(document(body), route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABAB");
  assert.ok(glyphs.every(g => g.fontSize === 12));
  assert.ok(glyphs.every(g => Math.abs(g.color.r - 160 / 255) < 0.001 && Math.abs(g.color.g - 32 / 255) < 0.001 && Math.abs(g.color.b - 48 / 255) < 0.001));
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[2]!.baselineY - advance) < 0.002,
    `expected ${advance}, got ${glyphs[0]!.baselineY - glyphs[2]!.baselineY}`);
});

// Recorded @matbee/libreoffice-converter 2.7.2 WASM results, not native execution.
// Reference wrapper: b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
const exactBottomCases = JSON.parse(readFileSync(new URL("./fixtures/docx-exact-line-bottom/wasm.json", import.meta.url), "utf8")) as {
  id: string; pages: {height: number; labels: string[]; origins: number[][]}[];
}[];
for (const fixture of exactBottomCases) it(`reserves the complete exact line box (${fixture.id})`, async () => {
  const input = readFileSync(new URL(`./fixtures/docx-exact-line-bottom/${fixture.id}.docx`, import.meta.url));
  const pages = await convert(input, "soffice");
  assert.deepEqual(pages.map(page => page.map(glyph => glyph.unicode).join("")), fixture.pages.map(page => page.labels.join("")));
  for (const [pageIndex, glyphs] of pages.entries()) {
    const expected = fixture.pages[pageIndex]!;
    for (const [lineIndex, origin] of expected.origins.entries()) {
      const first = glyphs[lineIndex * 3]!;
      assert.ok(Math.abs(first.matrix[4] - origin[0]!) < 0.15);
      assert.ok(Math.abs(first.baselineY - (expected.height - origin[1]!)) < 0.06);
      // PDF coordinates grow upwards; compare distance from the first baseline.
      assert.ok(Math.abs(glyphs[0]!.baselineY - first.baselineY - (origin[1]! - expected.origins[0]![1]!)) < 0.002);
      assert.equal(first.fontSize, 12);
    }
  }
});
for (const route of ["sync", "bytes", "file"] as const) it(`preserves exact bottom fitting through ${route}`, async () => {
  const fixture = exactBottomCases[1]!;
  const input = readFileSync(new URL(`./fixtures/docx-exact-line-bottom/${fixture.id}.docx`, import.meta.url));
  const pages = await convert(input, route);
  assert.deepEqual(pages.map(page => page.map(glyph => glyph.unicode).join("")), fixture.pages.map(page => page.labels.join("")));
  const expected = await convert(input, "soffice");
  for (const [pageIndex, glyphs] of pages.entries()) for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.baselineY - expected[pageIndex]![index]!.baselineY) < 0.002);
    assert.ok(Math.abs(glyph.matrix[4] - expected[pageIndex]![index]!.matrix[4]) < 0.002);
  }
});

for (const height of [160, 161, 162, 163, 164, 170]) it(`fits exact lines across 2/3/1-column sections (${height}pt)`, async () => {
  const perColumn = height <= 162 ? 6 : 7, expected: string[] = [];
  const body = [2, 3, 1].map((columns, sectionIndex) => {
    const labels = Array.from({length: 16}, (_, index) => `${"ABC"[sectionIndex]}${String(index + 1).padStart(2, "0")}`);
    for (let first = 0; first < labels.length; first += perColumn * columns) expected.push(labels.slice(first, first + perColumn * columns).join(""));
    const section = `<w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="12240" w:h="${height * 20}"/><w:pgMar w:top="360" w:bottom="360" w:left="1800" w:right="1800"/><w:cols w:num="${columns}" w:space="360"/></w:sectPr>`;
    return labels.map((label, index) => paragraph(label, '<w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/>' + (sectionIndex < 2 && index === labels.length - 1 ? section : ""), '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>')).join("") + (sectionIndex === 2 ? section : "");
  }).join("");
  const pages = await convert(document(body), "soffice");
  assert.deepEqual(pages.map(page => page.map(glyph => glyph.unicode).join("")), expected);
  const first = pages[0]!;
  assert.equal(first[perColumn * 3]!.matrix[4], 315.1);
  assert.ok(Math.abs(first[0]!.baselineY - first[perColumn * 3]!.baselineY) < 0.002);
});

// Recorded actual WASM: @matbee/libreoffice-converter 2.7.2,
// LibreOfficeDev 24.8.8.0.0 Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Courier New 24pt, no comment markers; baselines measured from the page top.
// Fixture ZIP members are unchanged; only archive compression was reapplied.
for (const route of routes) for (const [line, expected] of [
  [120, [82.85, 96.45, 129.2]], [180, [88.3, 108.7, 142.8]],
  [239, [93.5, 120.45, 155.85]], [240, [92, 119.2, 156.4]],
  [360, [92, 132.8, 183.6]]
] as const) it(`matches recorded compressed body spacing and ordinary controls (${route}, ${line})`, async () => {
  const input = readFileSync(new URL(`./fixtures/line-spacing/compressed-${line}.docx`, import.meta.url));
  const pages = await convert(input, route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before MARKER after.Before MARKER after.Second body paragraph.");
  assert.ok(glyphs.every(g => g.fontSize === 24));
  assert.deepEqual([...new Set(glyphs.map(g => Math.round((792 - g.baselineY) * 100) / 100))], expected);
});

for (const route of routes) it(`compresses each line's own font metrics without shifting the next paragraph (${route})`, async () => {
  // Arial: 253 twips at 11pt, 552 at 24pt. At 75% Writer's first line
  // floors 253*75/100 to 189; subsequent lines subtract truncated leading.
  const run = (text: string, size: number) => `<w:r><w:rPr><w:rFonts w:ascii="Helvetica"/><w:sz w:val="${size * 2}"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const source = document(`<w:p><w:pPr><w:spacing w:line="180"/></w:pPr>${run("A", 11)}${run("</w:t><w:br/><w:t>B", 24)}${run("</w:t><w:br/><w:t>C", 11)}</w:p>` + paragraph("D"));
  const pages = await convert(source, route);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.map(g => g.unicode).join(""), "ABCD");
  assert.deepEqual(pages[0]!.map(g => Math.round((792 - g.baselineY) * 100) / 100), [79.55, 98, 109.75, 126.95]);
});

for (const route of routes) for (const [line, expected] of [
  [0, [82.3, 94.95, 112.6]], [1, [82.3, 94.95, 112.6]], [119, [77, 83.35, 99.95]]
] as const) it(`uses Writer's zero-percent default and minimum proportional height (${route}, ${line})`, async () => {
  const pages = await convert(document(paragraph("A</w:t><w:br/><w:t>B", `<w:spacing w:line="${line}"/>`) + paragraph("C")), route);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.map(g => g.unicode).join(""), "ABC");
  assert.deepEqual(pages[0]!.map(g => Math.round((792 - g.baselineY) * 100) / 100), expected);
});

for (const fixture of ["auto-negative-240", "auto-zero", "compressed-180"]) it(`cancels spaced body export during retained input work without replacing output (${fixture})`, async () => {
  const input = readFileSync(new URL(`./fixtures/line-spacing/${fixture}.docx`, import.meta.url));
  const previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), failure = new Error("cancel compressed export");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal,
      inputBudget: {check() {setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => error === failure);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("normalizes only unsigned automatic zero to ordinary single spacing", () => {
  for (const rule of [undefined, "auto"]) for (const line of ["0", "00"]) {
    const spacing = docxLineSpacing(line, rule);
    assert.deepEqual(spacing, {line: 240, rule: "auto"});
    assert.equal(docxLineAdvance(13.8, spacing), 13.8);
  }
});

// Recorded actual WASM 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten:
// auto/0 and auto/240 pages are pixel-identical at 144, 288 and 576 DPI.
for (const route of routes) it(`matches recorded explicit zero automatic baselines (${route})`, async () => {
  const input = readFileSync(new URL("./fixtures/line-spacing/auto-zero.docx", import.meta.url));
  const pages = await convert(input, route);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.map(glyph => glyph.unicode).join(""), "AlphaBetaGamma");
  assert.ok(pages[0]!.every(glyph => glyph.fontSize === 24));
  assert.deepEqual([...new Set(pages[0]!.map(glyph => Math.round((792 - glyph.baselineY) * 100) / 100))], [92, 119.2, 146.4]);
});

for (const route of routes) for (const inherited of [false, true]) it(`resets inherited automatic spacing with zero (${route}, ${inherited})`, async () => {
  const zero = '<w:spacing w:line="0"/>';
  const body = paragraph("A</w:t><w:br/><w:t>B", '<w:pStyle w:val="Child"/>' + (inherited ? "" : zero))
    + paragraph("C</w:t><w:br/><w:t>D", '<w:pStyle w:val="Base"/>');
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="w"><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:line="480" w:lineRule="auto"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/><w:pPr>${inherited ? zero : ""}</w:pPr></w:style></w:styles>`)
  });
  const pages = await convert(input, route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[1]!.baselineY - 12.65) < 0.002);
  assert.ok(Math.abs(glyphs[2]!.baselineY - glyphs[3]!.baselineY - 25.3) < 0.002);
});

it("imports negative automatic spacing as bounded positive exact twips", () => {
  for (const rule of [undefined, "auto"]) for (const line of ["1", "240", "0480", "2147483647", "0".repeat(62) + "1"]) {
    const spacing = docxLineSpacing("-" + line, rule);
    assert.deepEqual(spacing, {line: Number(line), rule: "exact"});
    assert.equal(docxLineAdvance(27.2, spacing), Number(line) / 20);
  }
  for (const line of ["-", "--240", "-+240", "+240", "- 240", " -240", "-240 ", "-1.5", "-1e3", "-0x10", "-NaN", "-Infinity", "-0", "-00", "-2147483648", "-" + "0".repeat(63) + "1"]) {
    assert.throws(() => docxLineSpacing(line, "auto"), {message: "Invalid DOCX line spacing"});
  }
  for (const rule of ["exact", "atLeast"]) assert.throws(() => docxLineSpacing("-240", rule), {message: "Invalid DOCX line spacing"});
  assert.throws(() => docxLineSpacing("-240", "unknown"), {message: "Unsupported DOCX line spacing rule"});
});

// Recorded actual WASM 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0: Courier New 24pt.
// auto/-240 and auto/-480 match exact/240 and exact/480 respectively,
// including whole-page pixels at 144, 288 and 576 DPI. No live oracle.
for (const route of routes) for (const [line, expected] of [
  [240, [81.6, 93.6, 105.6]], [480, [91.2, 115.2, 139.2]]
] as const) it(`matches recorded negative automatic fixed-height baselines (${route}, -${line})`, async () => {
  const input = readFileSync(new URL(`./fixtures/line-spacing/auto-negative-${line}.docx`, import.meta.url));
  const pages = await convert(input, route);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.map(glyph => glyph.unicode).join(""), "AlphaBetaGamma");
  assert.ok(pages[0]!.every(glyph => glyph.fontSize === 24));
  assert.deepEqual([...new Set(pages[0]!.map(glyph => Math.round((792 - glyph.baselineY) * 100) / 100))], expected);
});

for (const route of routes) for (const inherited of [false, true]) it(`imports omitted-rule negative spacing without changing neighboring automatic spacing (${route}, ${inherited})`, async () => {
  const spacing = '<w:spacing w:line="-240"/>';
  const body = paragraph("A</w:t><w:br/><w:t>B", '<w:pStyle w:val="Child"/>' + (inherited ? "" : spacing))
    + paragraph("C</w:t><w:br/><w:t>D", '<w:pStyle w:val="Base"/>');
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="w"><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:line="480" w:lineRule="auto"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/><w:pPr>${inherited ? spacing : ""}</w:pPr></w:style></w:styles>`)
  });
  const pages = await convert(input, route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
  assert.ok(Math.abs(glyphs[0]!.baselineY - 710.4) < 0.002);
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[1]!.baselineY - 12) < 0.002);
  assert.ok(Math.abs(glyphs[2]!.baselineY - glyphs[3]!.baselineY - 25.3) < 0.002);
});
