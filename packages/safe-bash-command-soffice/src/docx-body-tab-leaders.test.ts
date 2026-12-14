import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const tab = (position = 2880, alignment = "left", leader = "hyphen") => `<w:tab w:val="${alignment}" w:pos="${position}" w:leader="${leader}"/>`;
const run = (text: string, font = "Arial", size = 12) => `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="${size * 2}"/></w:rPr><w:t>${text.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r>`;
const paragraph = (runs: string, stops = "", style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}<w:tabs>${stops}</w:tabs><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${runs}</w:p>`;
const document = (body: string, styles = "", margin = 90) => createStoredZipArchive({
  "word/document.xml": encode(`<w:document ${ns}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="${margin * 20}" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
});
const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), previous = encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    for (const line of new TextDecoder().decode(pdf.getPage(0).getRawContentStream()).split("\n")) {
      if (line.endsWith(" Tc")) assert.ok([...line.slice(0, -3)].every(char => "0123456789.+-".includes(char)), `PDF spacing must be a decimal: ${line}`);
    }
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number, tolerance = 0.011) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

// Recorded Matbee LibreOffice WASM 2.7.2 controls: 12pt, 144pt stop,
// 90pt left margin, Alpha<TAB>Beta. Preserve these layout-relative leader
// controls independently of the separately tested 0.1pt text-device origin.
for (const route of routes) for (const [font, alignment, count, dotCount, underscoreCount, underscoreStart, underscoreAdvance, beta, y] of [
  ["Arial", "left", 28, 33, 18, 120.7, 6.276, 234, 708.75],
  ["Arial", "right", 22, 26, 14, 120.7, 6.3, 209.316, 708.75],
  ["Courier New", "left", 15, 15, 16, 126, 6.72, 234, 710],
  ["Courier New", "right", 11, 11, 12, 126, 6.54, 205.2, 710]
] as const) it(`fills ${font} ${alignment} body tabs with supported leaders and preserves none/dot controls (${route})`, async () => {
  const plain = await convert(document(paragraph(run("Alpha\tBeta", font), tab(2880, alignment, "none"))), route);
  for (const [leader, character, expected] of [["hyphen", "-", count], ["middleDot", "·", count], ["dot", ".", dotCount], ["underscore", "_", underscoreCount], ["heavy", "_", underscoreCount]] as const) {
    const glyphs = await convert(document(paragraph(run("Alpha\tBeta", font), tab(2880, alignment, leader))), route);
    const fill = glyphs.filter(g => g.unicode === character), words = glyphs.filter(g => g.unicode !== character);
    assert.equal(fill.length, expected);
    const appearance = (items: typeof glyphs) => items.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize, g.color, g.baselineY]);
    assert.deepEqual(appearance(words), appearance(plain));
    assert.equal(words.map(g => g.unicode).join(""), "AlphaBeta");
    near(words[0]!.matrix[4] - 0.1, 90); near(words[5]!.matrix[4] - 0.1, beta); near(words[0]!.baselineY, y);
    const gapStart = words[4]!.matrix[4] + words[4]!.advanceWidth, gapEnd = words[5]!.matrix[4];
    for (const glyph of fill) {
      assert.equal(glyph.fontName, font === "Arial" ? "LiberationSans" : "LiberationMono");
      assert.equal(glyph.fontSize, 12); assert.equal(glyph.baselineY, words[0]!.baselineY);
      assert.deepEqual(glyph.color, words[0]!.color);
      assert.ok(glyph.matrix[4] >= gapStart - 0.011 && glyph.matrix[4] + (character === "_" ? (gapEnd - gapStart) / expected : glyph.advanceWidth) <= gapEnd + 0.011);
    }
    const last = fill.at(-1)!;
    assert.ok(gapEnd - last.matrix[4] - last.advanceWidth < last.advanceWidth + 0.011);
    // Compare every underscore origin with recorded WASM output, including the last
    // glyph: dividing the gap by the count overshoots the reference endpoint.
    if (character === "_") for (const [index, glyph] of fill.entries())
      near(glyph.matrix[4] - 0.1, underscoreStart + index * underscoreAdvance, 0.05);
  }
});

// Recorded Matbee LibreOffice WASM 2.7.2 Arial controls. All three one-twip
// neighbors share these counts; the right-aligned controls must not lose a dot.
// Dot advances are recorded for the three stop positions in order. The omitted
// left controls had different counts in the original spacing comparison.
for (const route of routes) for (const [size, leftCount, rightCount, baseline, rightBeta, firstDot, leftAdvances, rightAdvances] of [
  [10, 44, 37, 710.6, 220.75, 115.6, undefined, [2.83, 2.83, 2.83]],
  [11, 40, 32, 709.7, 218.65, 118.15, [3.069, 3.069, 3.069], [3.124, 3.124, 3.135]],
  [12, 35, 28, 708.75, 216.6, 120.7, undefined, [3.408, 3.408, 3.42]],
  [14, 29, 22, 706.85, 212.5, 125.8, [3.962, 3.962, 3.976], [3.92, 3.92, 3.92]]
] as const) for (const alignment of ["left", "right"] as const) {
  // Sync and retained file rendering are distinct; async/command share those paths.
  const positions = route === "sync" || route === "file" ? [3023, 3024, 3025] : [3024];
  for (const position of positions) it(`measures dotted fills in layout twips at ${size}pt ${alignment} ${position} (${route})`, async () => {
    const input = (leader: string) => document(paragraph(run("Alpha\tBeta", "Arial", size), tab(position, alignment, leader)));
    const plain = await convert(input("none"), route), glyphs = await convert(input("dot"), route);
    const dots = glyphs.filter(g => g.unicode === "."), words = glyphs.filter(g => g.unicode !== ".");
    assert.equal(dots.length, alignment === "left" ? leftCount : rightCount);
    const appearance = (items: typeof glyphs) => items.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize, g.color, g.baselineY]);
    assert.deepEqual(appearance(words), appearance(plain));
    assert.equal(words.map(g => g.unicode).join(""), "AlphaBeta");
    near(words[0]!.matrix[4] - 0.1, 90); near(words[0]!.baselineY, baseline);
    near(words[5]!.matrix[4] - 0.1, (alignment === "left" ? 241.3 : rightBeta) + (position - 3024) / 20, 0.16);
    const advance = (alignment === "left" ? leftAdvances : rightAdvances)?.[position - 3023];
    for (const [index, dot] of dots.entries()) {
      if (advance !== undefined) near(dot.matrix[4] - 0.1, firstDot + index * advance, 0.05);
      assert.deepEqual(dot.matrix.slice(0, 4), plain[0]!.matrix.slice(0, 4));
      assert.equal(dot.fontName, "LiberationSans"); assert.equal(dot.fontSize, size);
      assert.equal(dot.baselineY, words[0]!.baselineY);
      assert.deepEqual(dot.color, words[0]!.color);
    }
  });
}

// Recorded Courier controls from Matbee LibreOffice WASM 2.7.2, including
// one-twip neighbors of exact fills and translations of the same tab span.
for (const route of routes) for (const [size, alignment, stop, expected] of [
  [12, "left", 143.95, 14], [12, "left", 144, 15], [12, "left", 144.05, 15], [12, "left", 151.2, 16],
  [12, "right", 143.95, 10], [12, "right", 144, 11], [12, "right", 144.05, 11], [12, "right", 151.2, 12],
  [24, "left", 143.95, 4], [24, "left", 144, 5], [24, "left", 144.05, 5], [24, "left", 151.2, 5],
  [24, "right", 143.95, 0], [24, "right", 144, 1], [24, "right", 144.05, 1], [24, "right", 151.2, 1]
] as const)
if (route === "command" || route === "sync"
  || route === "file" && size === 12 && alignment === "left" && stop === 144
  || route === "async" && size === 24 && alignment === "right" && stop === 143.95)
it(`preserves integral dotted fills at ${size}pt ${alignment} ${stop}pt (${route})`, async () => {
  // Translate the short/exact boundaries at every margin; other spans use the normal margin.
  for (const margin of stop === 143.95 || stop === 144 ? [0, 72, 90, 108, 126] : [90]) {
    const input = (leader: string) => document(paragraph(run("Alpha\tBeta", "Courier New", size), tab(Math.round(stop * 20), alignment, leader)), "", margin);
    const plain = await convert(input("none"), route), glyphs = await convert(input("dot"), route);
    const dots = glyphs.filter(g => g.unicode === "."), words = glyphs.filter(g => g.unicode !== ".");
    assert.equal(dots.length, expected, `margin ${margin}`);
    const appearance = (items: typeof glyphs) => items.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize, g.color, g.baselineY]);
    assert.deepEqual(appearance(words), appearance(plain));
    near(words[0]!.matrix[4] - 0.1, margin);
    near(words[5]!.matrix[4] - 0.1, margin + stop - (alignment === "right" ? size * 2.4 : 0));
    const advance = dots.length > 1 ? dots[1]!.matrix[4] - dots[0]!.matrix[4] : size * 0.6;
    // Integral fills retain the natural pitch. Partial fills distribute the same
    // count across the gap, including the one-twip-short and wider controls.
    if (stop === 144 || stop === 144.05 || size === 12 && stop === 151.2) near(advance, size * 0.6);
    for (const [index, dot] of dots.entries()) {
      near(dot.matrix[4] - 0.1, margin + size * 3 + index * advance);
      assert.equal(dot.fontSize, size);
      assert.equal(dot.fontName, "LiberationMono");
      assert.equal(dot.baselineY, words[0]!.baselineY);
      assert.ok(dot.matrix[4] + dot.advanceWidth <= words[5]!.matrix[4] + 0.011);
    }
  }
});

// Individual glyph origins recorded from Matbee LibreOffice WASM 2.7.2.
// Wider 24pt gaps expose missing stretch even when the character count is right.
for (const route of ["sync", "file"] as const) for (const [leader, character] of [["hyphen", "-"], ["middleDot", "·"]] as const) for (const [font, alignment, size, stop, count, first, advance, baseline] of [
  ["Arial", "left", 12, 144, 28, 120.7, 4.032, 708.75],
  ["Arial", "right", 12, 144, 22, 120.7, 4.020, 708.75],
  ["Courier New", "left", 12, 144, 15, 126, 7.2, 710],
  ["Courier New", "right", 12, 144, 11, 126, 7.2, 710],
  ["Arial", "left", 24, 144, 10, 151.4, 8.256, 697.45],
  ["Arial", "left", 24, 240, 22, 151.4, 8.112, 697.45],
  ["Arial", "right", 24, 144, 4, 151.4, 8.4, 697.45],
  ["Arial", "right", 24, 240, 16, 151.4, 8.064, 697.45],
  ["Courier New", "left", 24, 144, 5, 162, 14.4, 700],
  ["Courier New", "left", 24, 240, 11, 162, 15.336, 700],
  ["Courier New", "right", 24, 144, 1, 162, 0, 700],
  ["Courier New", "right", 24, 240, 7, 162, 15.984, 700]
] as const) it(`distributes ${size}pt ${font} ${leader} leaders across a ${stop}pt ${alignment} tab (${route})`, async () => {
  const input = (fill: string) => document(paragraph(run("Alpha\tBeta", font, size), tab(stop * 20, alignment, fill)));
  const plain = await convert(input("none"), route), glyphs = await convert(input(leader), route);
  const fill = glyphs.filter(g => g.unicode === character);
  assert.equal(fill.length, count);
  const appearance = (items: typeof glyphs) => items.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize, g.color, g.baselineY]);
  assert.deepEqual(appearance(glyphs.filter(g => g.unicode !== character)), appearance(plain));
  for (const [index, glyph] of fill.entries()) {
    near(glyph.matrix[4] - 0.1, first + index * advance, 0.05);
    near(glyph.baselineY, baseline);
    assert.equal(glyph.fontSize, size);
    assert.equal(glyph.fontName, font === "Arial" ? "LiberationSans" : "LiberationMono");
    assert.deepEqual(glyph.matrix.slice(0, 4), plain[0]!.matrix.slice(0, 4));
    assert.deepEqual(glyph.color, plain[0]!.color);
  }
});

for (const route of ["async", "command"] as const) for (const [leader, character] of [["hyphen", "-"], ["middleDot", "·"]] as const) it(`preserves wide-tab ${leader} geometry (${route})`, async () => {
  const glyphs = await convert(document(paragraph(run("Alpha\tBeta", "Courier New", 24), tab(4800, "left", leader))), route);
  const fill = glyphs.filter(g => g.unicode === character);
  assert.equal(fill.length, 11);
  for (const [index, glyph] of fill.entries()) near(glyph.matrix[4] - 0.1, 162 + index * 15.336);
  near(glyphs.find(g => g.unicode === "B")!.matrix[4] - 0.1, 330);
});

for (const route of routes) for (const [leader, character] of [["hyphen", "-"], ["middleDot", "·"], ["underscore", "_"], ["heavy", "_"]] as const) it(`inherits ${leader} stops and resets adjacent none/dot stops without leakage (${route})`, async () => {
  const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(1440, "left", leader)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
  const body = paragraph(run("A\tB"), "", "Child")
    + paragraph(run("C\tD"), tab(1440, "left", "none"), "Child")
    + paragraph(run("E\tF"), tab(1440, "clear"), "Child")
    + paragraph(run("G\tH\tI\tJ"), tab(1440, "left", leader) + tab(2880, "left", "dot") + tab(4320, "left", "none"))
    + paragraph(run("K\tL"));
  const glyphs = await convert(document(body, styles), route);
  for (const [first, last, offset, fillCharacter] of [["A", "B", 72, character], ["C", "D", 72, ""], ["E", "F", 36, ""], ["G", "H", 72, character], ["H", "I", 72, "."], ["I", "J", 72, ""], ["K", "L", 36, ""]] as const) {
    const start = glyphs.find(g => g.unicode === first)!, end = glyphs.find(g => g.unicode === last)!;
    near(end.matrix[4] - start.matrix[4], offset);
    const fill = glyphs.filter(g => g.baselineY === start.baselineY && g.matrix[4] > start.matrix[4] && g.matrix[4] < end.matrix[4]);
    assert.equal(fill.length > 0, !!fillCharacter);
    assert.ok(fill.every(g => g.unicode === fillCharacter));
  }
});

for (const leader of ["dot", "hyphen", "middleDot", "underscore", "heavy"] as const) for (const failure of ["none", "input limit", "output limit", "storage", "cancel publication", "too many stops"] as const) it(`keeps ${leader} conversion bounded and atomic on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  let largestRead = 0, largestWrite = 0, painted = false, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes(leader === "dot" ? " Tj\n" : " Tc\n")) {
      painted = true;
      await this.prepare();
      if (failure === "storage") throw new Error(`${leader} storage failed`);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    const input = document(paragraph(run("Alpha\tBeta"), Array.from({length: failure === "too many stops" ? 65 : 1}, (_, i) => tab(2880 + i, "left", leader)).join("")));
    const previous = encode("previous PDF");
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancel publication") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, RangeError);
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit" && failure !== "too many stops") {
      assert.ok(painted, `${leader} painting reached`);
      assert.ok(opened > 0, "caller-owned storage used");
    }
    assert.equal(scratch.size, 0, "temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
