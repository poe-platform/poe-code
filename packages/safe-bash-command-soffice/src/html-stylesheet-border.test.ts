import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import recorded from "./fixtures/html-stylesheet-border.json" with {type: "json"};

const near = (actual: number, expected: number, tolerance = 0.06) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
for (const sample of recorded.cases) test(`HTML stylesheet paragraph borders match recorded WASM: ${sample.name}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(page.images.length, 0);
    assert.equal(page.paths.length, sample.paths.length);
    for (const expected of sample.paths) {
      assert.ok(page.paths.some(path => {
        const move = path.segments[0], line = path.segments[1];
        if (move?.kind !== "move" || line?.kind !== "line") return false;
        const points = [move.x, page.height - move.y, line.x, page.height - line.y];
        return [expected.points, [...expected.points.slice(2), ...expected.points.slice(0, 2)]]
          .some(expected => points.every((value, axis) => Math.abs(value - expected[axis]!) < 0.06))
          && Math.abs(path.strokeWidth - expected.width) < 0.001
          && path.strokeColor && [path.strokeColor.r, path.strokeColor.g, path.strokeColor.b]
            .every((value, channel) => Math.abs(value - expected.color[channel]!) < 0.001)
          && !path.dashArray?.length && (path.lineCap ?? 0) === 0;
      }), JSON.stringify(expected));
    }
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), sample.lines.map(line => line.text).join(""));
    let offset = 0;
    for (const line of sample.lines) {
      for (const [column, glyph] of page.glyphs.slice(offset, offset + line.text.length).entries()) {
        assert.equal(glyph.fontName, "LiberationMono");
        assert.equal(glyph.fontSize, 12);
        near(glyph.matrix[4], line.x + column * 7.2, 0.11);
        near(page.height - glyph.baselineY, line.y, 0.001);
        [glyph.color.r, glyph.color.g, glyph.color.b].forEach((value, channel) => near(value, line.color[channel]!, 0.001));
      }
      offset += line.text.length;
    }
    // The separately authored explicit-side controls had identical WASM pixels.
    const actual = parseHtmlBlocks(sample.html)[1]!, canonical = parseHtmlBlocks(sample.canonical)[1]!;
    assert.deepEqual(actual.paragraphBox, canonical.paragraphBox);
    assert.deepEqual(actual.bottomBorder, canonical.bottomBorder);
  } finally {await fs.destroy();}
});

test("class boxes preserve CSS parsing, selector scope and rule boundaries", () => {
  const [box, clear, heading, div] = parseHtmlBlocks(String.raw`<style>
    @import "https://example.com/borders.css";
    .b\6f x {border:2pt solid #cc0000;border-color:#0000cc}
    .box {color:green} P.box {border-left:3pt solid #cc0000}
    .box:hover {border:none} .box.other {border:none} .box span {border:none}
    @media all {.box {border:none}} .box, .other {border:none}
    .clear {border:2pt solid red} .clear {border:none}
    h1.box {border:4pt solid green} div.box {border:4pt solid green}
    </style><style>.box {font-weight:bold}</style>
    <p class="box">A<span style="border:none">B</span></p>
    <p class="clear">Clear</p><h1 class="box">Heading</h1><div class="box">Div</div>`);
  assert.deepEqual(box!.paragraphBox, {borders: {left: {width: 3, color: "cc0000"}}, padding: {left: 1.4}});
  assert.equal(box!.bottomBorder, undefined);
  assert.equal(box!.styles![0]!.color, "008000");
  assert.equal(box!.styles![0]!.bold, true);
  for (const block of [clear, heading, div]) {
    assert.equal(block!.paragraphBox, undefined);
    assert.equal(block!.bottomBorder, undefined);
  }
  const [sameRule, laterRule] = parseHtmlBlocks('<style>.one {border:2pt solid red;border-color:blue} ' +
    '.two {border:2pt solid red} .two {border-color:blue}</style><p class="one">Same</p><p class="two">Separate</p>');
  assert.equal(sameRule!.bottomBorder?.color, "0000ff");
  assert.equal(laterRule!.bottomBorder, undefined);
});

test("plain paragraph boxes preserve selector scope, rule order and inline resets", () => {
  const blocks = parseHtmlBlocks(String.raw`<style>
    @import "https://example.com/borders.css";
    \70 {border:2pt solid red !important;border:3pt solid blue}
    p:hover {border:none} p span {border:none} p, div {border:none}
    @media all {p {border:none}} div {border:4pt solid green}
    </style><style>P {color:green}</style>
    <p>Plain<span style="border:none"> span</span></p>
    <p style="border:none">Clear</p><p style="border-color:red">Component</p>
    <p style="border-left:1pt solid green">Side</p><p>Next</p>
    <h1>Heading</h1><div>Div</div>`);
  assert.deepEqual(blocks.map(block => block.bottomBorder?.width), [3, undefined, undefined, undefined, 3, undefined, undefined]);
  assert.deepEqual(blocks.map(block => block.paragraphBox?.borders.left), [
    {width: 3, color: "0000ff"}, undefined, undefined, {width: 1, color: "008000"},
    {width: 3, color: "0000ff"}, undefined, undefined
  ]);
  for (const sheet of ["p {border:2pt solid red} p {border:none}", "p {border:2pt solid red} p {border-color:blue}"]) {
    const block = parseHtmlBlocks(`<style>${sheet}</style><p>Clear</p>`)[0]!;
    assert.equal(block.paragraphBox, undefined);
    assert.equal(block.bottomBorder, undefined);
  }
  const [later] = parseHtmlBlocks('<style>p {border:none !important}</style><style>p {border-bottom:1pt solid blue}</style><p>Later</p>');
  assert.deepEqual(later!.bottomBorder, {width: 1, color: "0000ff", space: 1.4});
  for (const sheet of ["p {border:2pt solid red} .box {border-left:1pt solid blue}", ".box {border-left:1pt solid blue} p {border:2pt solid red}"]) {
    const [plain, boxed] = parseHtmlBlocks(`<style>${sheet}</style><p class="unknown">Plain</p><p class="box">Boxed</p>`);
    assert.equal(plain!.bottomBorder?.width, 2);
    assert.deepEqual(boxed!.paragraphBox, {borders: {left: {width: 1, color: "0000ff"}}, padding: {left: 1.4}});
    assert.equal(boxed!.bottomBorder, undefined);
  }
});

test("stylesheet border output limits preserve files and release scratch handles", async () => {
  const fs = createMemoryFuseFileSystem(), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  const input = new TextEncoder().encode(recorded.cases.find(sample => sample.name === "tag")!.html);
  const previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: {maxOutputBytes: 1}}).execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.html"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), {name: "RangeError"});
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
