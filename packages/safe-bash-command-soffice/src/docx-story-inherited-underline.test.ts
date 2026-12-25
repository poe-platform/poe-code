import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-story-inherited-underline/metrics.json" with {type: "json"};

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-inherited-underline/${name}.docx`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "file" | "sync" | "async", format = "pdf") {
  const original = input.slice(), args = ["--headless", "--convert-to", format, "/input.docx"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
    fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", `input.${format}`]);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
const close = (actual: number, expected: number, tolerance = 0.2) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} vs ${expected}`);
function paintedIntervals(intervals: number[][]): number[][] {
  const merged: number[][] = [];
  for (const interval of [...intervals].sort((a, b) => a[0]! - b[0]!)) {
    const previous = merged.at(-1);
    if (previous && interval[0]! <= previous[1]! + 0.001) previous[1] = Math.max(previous[1]!, interval[1]!);
    else merged.push([...interval]);
  }
  return merged;
}
function assertIntervals(actual: number[][], expected: number[][]) {
  const merged = paintedIntervals(actual), reference = paintedIntervals(expected);
  assert.equal(merged.length, reference.length, "painted underline interval count");
  for (const [i, interval] of merged.entries()) {
    close(interval[0]!, reference[i]![0]!);
    close(interval[1]!, reference[i]![1]!);
  }
}
it("accepts recorded reference strokes under the production comparison", () => {
  const original = structuredClone(reference);
  for (const sample of reference) for (const line of sample.lines)
    assertIntervals(line.intervals, line.intervals);
  assert.deepEqual(reference, original);
  const sample = reference.find(sample => sample.name === "story-underline-inheritance-header-single-paragraph")!;
  const intervals = paintedIntervals(sample.lines[0]!.intervals);
  assert.equal(intervals.length, 2);
  for (const [i, expected] of [[90, 170], [170.05, 198.75]].entries())
    expected.forEach((value, j) => close(intervals[i]![j]!, value, 0.001));
});
it("rejects welded gaps, additional gaps and displaced underline endpoints", () => {
  const sample = reference.find(sample => sample.name === "story-underline-inheritance-header-single-paragraph")!;
  const expected = sample.lines[0]!.intervals;
  for (const actual of [
    [[90, 198.75]],
    [[90, 128.65], [128.7, 170], [170.05, 198.75]],
    [[90, 170], [170.05, 199]],
  ]) assert.throws(() => assertIntervals(actual, expected), assert.AssertionError);
});
for (const route of ["sync", "async", "file", "command"] as const)
it(`joins body underlines across explicit baseline resets (${route})`, async () => {
  const page = PdfDocument.load(await convert(fixture("story-underline-inheritance-header-single-defaults"), route)).getPage(0);
  const {glyphs, paths} = page.evaluateDisplayList();
  const body = glyphs.filter(glyph => Math.abs(page.height - glyph.baselineY - 83.25) < 0.01);
  assert.equal(body.map(glyph => glyph.unicode).join(""), "Before X After");
  for (const [index, relative] of [38.7, 46.7, 50.024].entries())
    close(body[7 + index]!.matrix[4] - body[0]!.matrix[4], relative, 0.02);
  const intervals = paths.flatMap(path => {
    const [start, end] = path.segments;
    return start?.kind === "move" && end?.kind === "line" && Math.abs(page.height - start.y - 84.55) < 0.001
      ? [[start.x, end.x]] : [];
  }).sort((a, b) => a[0]! - b[0]!);
  assert.ok(intervals.length > 0);
  let right = intervals[0]![1]!;
  for (const interval of intervals.slice(1)) {
    assert.ok(interval[0]! <= right + 0.001, `underline gap: ${right} to ${interval[0]}`);
    right = Math.max(right, interval[1]!);
  }
  close(intervals[0]![0]!, 90, 0.001);
  close(right, 165.4);
});
// Recorded @matbee/libreoffice-converter 2.7.2 WASM: header/footer ×
// single/double/words × direct/character/paragraph/defaults/basedOn/none.
// Raw reference strokes retain the measured 0.05 pt gaps between story portions.
for (const sample of reference) it(`retains inherited story underline: ${sample.name}`, async () => {
  const input = fixture(sample.name), pdf = PdfDocument.load(await convert(input, "file"));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  const lines: {y: number; width: number; color: number[]; intervals: number[][]}[] = [];
  for (const path of display.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    close(start.y, end.y, 0.001);
    const y = page.height - start.y, color = [path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b];
    let line = lines.find(line => Math.abs(line.y - y) < 0.001 && Math.abs(line.width - path.strokeWidth) < 0.001 && line.color.every((value, i) => value === color[i]));
    if (!line) {line = {y, width: path.strokeWidth, color, intervals: []}; lines.push(line);}
    line.intervals.push([start.x, end.x]);
  }
  assert.equal(lines.length, sample.lines.length);
  for (const expected of sample.lines) {
    const actual = lines.find(line => Math.abs(line.y - expected.y) < 0.001);
    assert.ok(actual, JSON.stringify(expected));
    close(actual.width, expected.width, 0.001);
    assert.deepEqual(actual.color, expected.color);
    // Keep raw reference strokes and coalesce only touching painted intervals.
    assertIntervals(actual.intervals, expected.intervals);
  }
  const buffered = PdfDocument.load(await convert(input, "sync")).getPage(0).evaluateDisplayList();
  // Buffered and retained writers emit the body and stories in different orders.
  const [actualGlyphs, expectedGlyphs] = [display, buffered].map(result => [...result.glyphs].sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]));
  assert.equal(actualGlyphs!.length, expectedGlyphs!.length);
  for (const [i, glyph] of actualGlyphs!.entries()) {
    const expected = expectedGlyphs![i]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color], [expected.unicode, expected.fontName, expected.fontSize, expected.color]);
    glyph.matrix.forEach((value, index) => close(value, expected.matrix[index]!, 0.000001));
    close(glyph.advanceWidth, expected.advanceWidth, 0.000001);
  }
});
for (const route of ["command", "async"] as const) for (const name of ["header-words-chain", "footer-double-paragraph", "header-single-reset"])
it(`preserves inherited story underline through ${route}: ${name}`, async () => {
  const input = fixture(`story-underline-inheritance-${name}`);
  const actual = PdfDocument.load(await convert(input, route)).getPage(0).evaluateDisplayList();
  const expected = PdfDocument.load(await convert(input, "file")).getPage(0).evaluateDisplayList();
  assert.deepEqual(actual, expected);
});

const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
// Recorded WASM ODT controls: Alpha/Gamma inherit single; Beta explicitly resets it.
for (const kind of ["header", "footer"]) for (const source of ["char", "parent", "para"])
it(`preserves inherited ODT ${kind} underline from ${source} with a direct reset`, async () => {
  const input = fixture(`odt-story-format-returned-${kind}-underline-${source}`);
  const parts = readZipArchiveEntries(await convert(input, "file", "odt"));
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml")), {retainContent: true}))];
  const story = nodes.find(node => node.localName === kind);
  assert.ok(story);
  // Named styles wrap the automatic spans; inspect each text run once.
  assert.equal(text(story).trim(), "Alpha Beta Gamma");
  const spans = [...elements(story)].filter(node => node.localName === "span" && node.content.some(part => part.kind === "text" && part.text.trim()));
  const runs = spans.map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"));
    const properties = style?.children.find(node => node.localName === "text-properties");
    assert.ok(properties);
    return {text: text(span), underline: attr(properties, "text-underline-style"), type: attr(properties, "text-underline-type")};
  });
  assert.deepEqual(runs.map(run => run.text.trim()), ["Alpha", "Beta", "Gamma"]);
  assert.deepEqual(runs.map(run => [run.underline, run.type]), [["solid", "single"], ["none", undefined], ["solid", "single"]]);
});
