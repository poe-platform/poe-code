import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { docxLineNumbering } from "./docx-page-size.js";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const fixtures = new URL("./fixtures/docx-line-numbers/", import.meta.url);
type Glyph = [string, number, number, string, number, number[]];
const reference: {cases: {input: string; distance?: number; pages: {wasmBody: Glyph[]; numbers: Glyph[]}[]}[]} = JSON.parse(readFileSync(new URL("reference.json", fixtures), "utf8"));
reference.cases.push(...JSON.parse(readFileSync(new URL("default-start.json", fixtures), "utf8")).cases);
reference.cases.push(...JSON.parse(readFileSync(new URL("suppression.json", fixtures), "utf8")).cases);
reference.cases.push(...JSON.parse(readFileSync(new URL("section-restart.json", fixtures), "utf8")).cases);
reference.cases.push(...JSON.parse(readFileSync(new URL("paint-origin.json", fixtures), "utf8")).cases);
reference.cases.push(...JSON.parse(readFileSync(new URL("section-hard-break.json", fixtures), "utf8")).cases);
// Recorded WASM glyphs are identical with an explicit newPage restart or none.
for (const interval of [1, 2]) reference.cases.push({
  ...reference.cases.find(fixture => fixture.input === `line-number-boundary-c${interval}-plain.docx`)!,
  input: `line-number-boundary-c${interval}-restart-omitted.docx`
});
const geometry = (glyph: PdfPlacedGlyph) => [glyph.unicode, glyph.matrix, glyph.bbox, glyph.advanceWidth, glyph.fontName, glyph.fontSize, glyph.color];
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const fs = createMemoryFuseFileSystem(), original = new Uint8Array(input), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal(Buffer.compare(files.get("/input.docx")!, original), 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const retained = route === "command" || route === "file";
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), retained ? ["input.pdf"] : []);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
  } finally { await fs.destroy(); }
}
function checkGlyphs(actual: readonly PdfPlacedGlyph[], expected: Glyph[], height: number, tolerance: number) {
  assert.equal(actual.length, expected.length);
  for (const [index, [char, x, y, font, size, color]] of expected.entries()) {
    const glyph = actual[index]!;
    assert.equal(glyph.unicode, char);
    assert.ok(Math.abs(glyph.matrix[4] - x) <= tolerance, `${char}: x=${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(height - glyph.baselineY - y) <= tolerance, `${char}: y=${height - glyph.baselineY}, expected ${y}`);
    assert.equal(glyph.fontSize, size);
    assert.ok(glyph.fontName.includes(font), glyph.fontName);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], color);
  }
}
// The command and synchronous SDK own separate renderers; wrappers get smoke coverage below.
for (const route of ["command", "sync"] as const) for (const fixture of reference.cases)
it(`preserves body geometry and matches recorded WASM line numbers (${route}, ${fixture.input})`, async () => {
  const input = readFileSync(new URL(fixture.input, fixtures)), pdf = await convert(input, route);
  const entries = Object.fromEntries(readZipArchiveEntries(input));
  let xml = new TextDecoder().decode(entries["word/document.xml"]);
  // Remove line numbering from every section, preserving its body and page layout.
  for (let start = xml.indexOf("<w:lnNumType "); start >= 0; start = xml.indexOf("<w:lnNumType "))
    xml = xml.slice(0, start) + xml.slice(xml.indexOf("/>", start) + 2);
  entries["word/document.xml"] = new TextEncoder().encode(xml);
  const plain = await convert(createStoredZipArchive(entries), route);
  assert.equal(pdf.pageCount, fixture.pages.length);
  assert.equal(pdf.pageCount, plain.pageCount);
  for (const [index, expected] of fixture.pages.entries()) {
    const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
    const numbers = glyphs.filter(glyph => glyph.matrix[4] < 89), body = glyphs.filter(glyph => glyph.matrix[4] >= 89);
    checkGlyphs(numbers, expected.numbers, page.height, 0.001);
    assert.deepEqual(body.map(geometry), plain.getPage(index).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim()).map(geometry), "numbering preserves exact body geometry");
    checkGlyphs(body, expected.wasmBody, page.height, 0.11);
    for (const number of numbers.filter((glyph, index) => numbers[index + 1]?.baselineY !== glyph.baselineY)) assert.ok(Math.abs(90.1 - number.matrix[4] - number.advanceWidth - (fixture.distance ?? 9)) < 0.05);
  }
});

function repeatedLines(count: number, interval = 1, restart = "newPage") {
  const entries = Object.fromEntries(readZipArchiveEntries(readFileSync(new URL("line-number-next-paragraphs-count1.docx", fixtures))));
  const properties = '<w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/></w:pPr>';
  const run = '<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Alpha</w:t></w:r>';
  entries["word/document.xml"] = new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${`<w:p>${properties}${run}</w:p>`.repeat(count)}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/><w:lnNumType w:countBy="${interval}" w:start="0" w:restart="${restart}" w:distance="180"/></w:sectPr></w:body></w:document>`);
  return createStoredZipArchive(entries);
}
for (const route of ["command", "sync"] as const) it(`keeps the existing RTL label origin (${route})`, async () => {
  const document = (interval: number) => {
    const entries = Object.fromEntries(readZipArchiveEntries(repeatedLines(12, interval)));
    entries["word/document.xml"] = new TextEncoder().encode(new TextDecoder().decode(entries["word/document.xml"]).replaceAll("<w:pPr>", "<w:pPr><w:bidi/>"));
    return createStoredZipArchive(entries);
  };
  const pdf = await convert(document(1), route), plain = await convert(document(0), route);
  assert.equal(pdf.pageCount, 1);
  assert.equal(plain.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const numbers = glyphs.filter(glyph => glyph.matrix[4] < 89), body = glyphs.filter(glyph => glyph.matrix[4] >= 89);
  assert.deepEqual(body.map(geometry), plain.getPage(0).evaluateDisplayList().glyphs.map(geometry));
  const baselines = [...new Set(numbers.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, 12);
  for (const [index, baseline] of baselines.entries()) {
    const label = numbers.filter(glyph => glyph.baselineY === baseline);
    assert.equal(label.map(glyph => glyph.unicode).join(""), String(index + 1));
    assert.equal(label[0]!.matrix[4], index < 9 ? 74.35 : 67.65);
  }
});
for (const route of ["command", "sync"] as const) for (const [count, interval, restart] of [[12, 1, "newPage"], [40, 1, "newPage"], [12, 2, "newPage"], [40, 5, "newPage"], [12, 0, "newPage"], [40, 1, "continuous"], [80, 5, "continuous"], [40, 2, "newSection"]] as const)
it(`right-aligns labels across natural overflow (${route}, ${count} lines, interval ${interval}, ${restart})`, async () => {
  const pdf = await convert(repeatedLines(count, interval, restart), route), plain = await convert(repeatedLines(count, 0), route);
  assert.equal(pdf.pageCount, Math.ceil(count / 36));
  assert.equal(pdf.pageCount, plain.pageCount);
  let total = 0;
  for (let index = 0; index < pdf.pageCount; index++) {
    const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs, body = glyphs.filter(glyph => glyph.matrix[4] >= 89), numbers = glyphs.filter(glyph => glyph.matrix[4] < 89);
    assert.deepEqual(body.map(geometry), plain.getPage(index).evaluateDisplayList().glyphs.map(geometry));
    const baselines = [...new Set(body.map(glyph => glyph.baselineY))];
    const offset = restart === "newPage" ? 0 : total;
    assert.equal(numbers.map(glyph => glyph.unicode).join(""), baselines.flatMap((_, line) => interval && (offset + line + 1) % interval === 0 ? [String(offset + line + 1)] : []).join(""));
    for (const [line, baseline] of baselines.entries()) {
      const label = numbers.filter(glyph => glyph.baselineY === baseline);
      if (!interval || (offset + line + 1) % interval) { assert.equal(label.length, 0); continue; }
      assert.equal(label.map(glyph => glyph.unicode).join(""), String(offset + line + 1));
      const last = label.at(-1)!;
      assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - 81.1) < 0.05);
      for (const glyph of label) { assert.ok(glyph.fontName.includes("LiberationSans")); assert.equal(glyph.fontSize, 12); assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0}); }
    }
    total += baselines.length;
  }
  assert.equal(total, count);
});
for (const route of ["command", "sync"] as const) for (const modes of [
  ["newSection", "newSection"], ["continuous", "newSection"], ["newSection", "continuous"], ["newPage", "newSection"]
]) it(`composes section restarts, authored starts and natural overflow (${route}, ${modes.join(" → ")})`, async () => {
  const entries = Object.fromEntries(readZipArchiveEntries(repeatedLines(1)));
  const starts = [9, 23], interval = 2, count = 12;
  const document = (numbered: boolean) => {
    const sections = modes.map((mode, section) => {
      const properties = `<w:sectPr><w:pgSz w:w="12240" w:h="5040"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/><w:type w:val="nextPage"/>${numbered ? `<w:lnNumType w:countBy="${interval}" w:start="${starts[section]}" w:restart="${mode}" w:distance="180"/>` : ""}</w:sectPr>`;
      const paragraphs = Array.from({length: count}, (_, line) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/><w:widowControl w:val="0"/>${line === 0 ? "<w:keepNext/>" : ""}${line === count - 1 && section < modes.length - 1 ? properties : ""}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Alpha</w:t></w:r></w:p>`).join("");
      return paragraphs + (section === modes.length - 1 ? properties : "");
    }).join("");
    return createStoredZipArchive({...entries, "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${sections}</w:body></w:document>`)});
  };
  const pdf = await convert(document(true), route), plain = await convert(document(false), route);
  assert.equal(pdf.pageCount, modes.length * 2);
  assert.equal(pdf.pageCount, plain.pageCount);
  let number = starts[0]!;
  for (const [section, mode] of modes.entries()) {
    if (section && mode === "newSection") number = starts[section]!;
    for (let part = 0; part < 2; part++) {
      if (part && mode === "newPage") number = 0;
      const pageIndex = section * 2 + part, glyphs = pdf.getPage(pageIndex).evaluateDisplayList().glyphs;
      const body = glyphs.filter(glyph => glyph.matrix[4] >= 89), labels = glyphs.filter(glyph => glyph.matrix[4] < 89);
      assert.deepEqual(body.map(geometry), plain.getPage(pageIndex).evaluateDisplayList().glyphs.map(geometry));
      const baselines = [...new Set(body.map(glyph => glyph.baselineY))];
      assert.equal(baselines.length, 6);
      for (const baseline of baselines) {
        number++;
        assert.equal(labels.filter(glyph => glyph.baselineY === baseline).map(glyph => glyph.unicode).join(""), number % interval ? "" : String(number));
      }
    }
  }
});
for (const route of ["command", "sync"] as const) it(`composes line-number suppression defaults, style resets and boolean values (${route})`, async () => {
  const entries = Object.fromEntries(readZipArchiveEntries(repeatedLines(1)));
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  entries["word/styles.xml"] = new TextEncoder().encode(`<w:styles xmlns:w="${namespace}">
    <w:docDefaults><w:pPrDefault><w:pPr><w:suppressLineNumbers/></w:pPr></w:pPrDefault></w:docDefaults>
    <w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:suppressLineNumbers/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="Reset"><w:basedOn w:val="Base"/><w:pPr><w:suppressLineNumbers w:val="false"/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Reset"/></w:style>
  </w:styles>`);
  const properties = ["", '<w:pStyle w:val="Base"/>', '<w:pStyle w:val="Child"/>',
    ...["0", "false", "off"].map(value => `<w:pStyle w:val="Base"/><w:suppressLineNumbers w:val="${value}"/>`),
    ...["1", "true", "on"].map(value => `<w:pStyle w:val="Child"/><w:suppressLineNumbers w:val="${value}"/>`),
    '<w:pStyle w:val="Child"/>'];
  const body = properties.map(property => `<w:p><w:pPr>${property}<w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Alpha</w:t></w:r></w:p>`).join("");
  entries["word/document.xml"] = new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${body}<w:sectPr><w:pgMar w:left="1800" w:right="1800"/><w:lnNumType w:countBy="1"/></w:sectPr></w:body></w:document>`);
  const pdf = await convert(createStoredZipArchive(entries), route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.filter(glyph => glyph.matrix[4] >= 89).map(glyph => glyph.baselineY))];
  assert.equal(lines.length, properties.length);
  assert.deepEqual(lines.map(y => glyphs.filter(glyph => glyph.matrix[4] < 89 && glyph.baselineY === y).map(glyph => glyph.unicode).join("")),
    ["", "", "1", "2", "3", "4", "", "", "", "5"]);
});
for (const route of ["file", "async"] as const) for (const input of ["line-number-options-next-count2-start0-newPage.docx", "line-number-options-next-count1-start9-continuous.docx", "line-number-returned-twelve-distanceNone.docx", "line-number-boundary-c2-start-omitted.docx", "line-number-boundary-c2-restart-omitted.docx", "line-number-composition-c2-suppressed-hardbreak.docx", "line-number-boundary-c1-style-reset.docx", "line-number-boundary-c2-restart-newSection.docx", "line-number-section-clean-c2-newSection.docx", "line-number-break-c1-continuous-continuous-hardbreak.docx", "line-number-break-c2-newSection-continuous-hardbreak.docx"]) it(`paints authored line numbers through ${route}: ${input}`, async () => {
  const pdf = await convert(readFileSync(new URL(input, fixtures)), route);
  const expected = reference.cases.find(fixture => fixture.input === input)!;
  assert.equal(pdf.pageCount, expected.pages.length);
  for (const [index, page] of expected.pages.entries()) checkGlyphs(pdf.getPage(index).evaluateDisplayList().glyphs.filter(glyph => glyph.matrix[4] < 89), page.numbers, pdf.getPage(index).height, 0.001);
});

for (const [route, failure] of [["command", "none"], ["command", "input limit"], ["command", "storage failure"], ["command", "output limit"], ["command", "cancel publication"], ["file", "output limit"]] as const)
it(`retains bounded I/O and atomic line-number publication (${route}, ${failure})`, async () => {
  const source = readFileSync(new URL("line-number-break-c1-newSection-continuous-hardbreak.docx", fixtures));
  // Spill enough pages to reach the injected eighth-write failure; reject small inputs before spilling.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(failure === "input limit" ? 0 : defaultStorageCacheBytes + 256 * 1024)});
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/output/input.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384);
        if (++writes === 8 && failure === "storage failure") throw stopped;
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        largest = Math.max(largest, bytes.length);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    const limits = failure === "output limit" ? {maxOutputBytes: 10} : failure === "input limit" ? {maxInputBytes: input.length - 1} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : failure === "input limit" ? {message: "Input byte limit exceeded"} : (error: unknown) => error === stopped);
    fs.read = read;
    if (failure === "input limit") assert.equal(created, 0);
    else assert.ok(created > 0 && writes > 0);
    assert.equal(closed, created);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/output/input.pdf"), saved);
    else {
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")), page = pdf.getPage(0);
      checkGlyphs(page.evaluateDisplayList().glyphs.filter(glyph => glyph.matrix[4] < 89), reference.cases.find(fixture => fixture.input === "line-number-break-c1-newSection-continuous-hardbreak.docx")!.pages[0]!.numbers, page.height, 0.001);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
  } finally { await fs.destroy(); }
});

it("defaults only absent line-number distances and preserves invalid-value handling", () => {
  const attributes = {countBy: "1", start: "0", restart: "newPage"};
  assert.deepEqual(docxLineNumbering(attributes), {distance: 14.15, interval: 1, start: 0, restart: "newPage"});
  for (const distance of ["", " ", "-1", "1.5", "1e2", "invalid", "288001", "9007199254740992"])
    assert.equal(docxLineNumbering({...attributes, distance}), undefined, JSON.stringify(distance));
  assert.equal(docxLineNumbering({...attributes, distance: " 0 "})?.distance, 0);
  assert.equal(docxLineNumbering({...attributes, distance: "288000"})?.distance, 14400);
});

it("defaults only absent line-number starts and preserves authored values and disabling", () => {
  const attributes = {countBy: "1", restart: "newPage", distance: "180"};
  assert.deepEqual(docxLineNumbering(attributes), {distance: 9, interval: 1, start: 0, restart: "newPage"});
  for (const start of ["", " ", "-1", "1.5", "1e2", "invalid", "9007199254740992"])
    assert.equal(docxLineNumbering({...attributes, start}), undefined, JSON.stringify(start));
  assert.equal(docxLineNumbering({...attributes, start: " 9 "})?.start, 9);
  assert.equal(docxLineNumbering({...attributes, start: "9007199254740991"})?.start, Number.MAX_SAFE_INTEGER);
  assert.equal(docxLineNumbering({...attributes, countBy: "0"}), undefined);
  assert.equal(docxLineNumbering({...attributes, countBy: "2"})?.interval, 2);
  assert.equal(docxLineNumbering({...attributes, restart: "continuous"})?.restart, "continuous");
});

it("defaults only absent line-number restarts and preserves authored values and disabling", () => {
  const attributes = {countBy: "1", start: "0", distance: "180"};
  assert.deepEqual(docxLineNumbering(attributes), {distance: 9, interval: 1, start: 0, restart: "newPage"});
  for (const restart of ["", " ", "invalid", "newPage "])
    assert.equal(docxLineNumbering({...attributes, restart}), undefined, JSON.stringify(restart));
  for (const restart of ["newPage", "continuous", "newSection"])
    assert.equal(docxLineNumbering({...attributes, restart})?.restart, restart);
  assert.equal(docxLineNumbering({...attributes, countBy: "0"}), undefined);
  assert.equal(docxLineNumbering({...attributes, countBy: "2"})?.interval, 2);
  assert.equal(docxLineNumbering({...attributes, start: "9"})?.start, 9);
  assert.deepEqual(docxLineNumbering({countBy: "1"}), {distance: 14.15, interval: 1, start: 0, restart: "newPage"});
});
