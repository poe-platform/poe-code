import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import mixed from "./fixtures/docx-table-equivalent-runs/mixed.json" with {type: "json"};
import reference from "./fixtures/docx-table-equivalent-runs/reference.json" with {type: "json"};

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-table-equivalent-runs/${name}.docx`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [612, 792]);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8 WASM.
// Each merged/split pair has equivalent XML and identical recorded full pages.
// Pinned core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: portxt.cxx
// SwTextPortion::Paint and itrpaint.cxx distinguish painting from portion movement.
for (const route of ["command", "sync"] as const)
for (const sample of reference)
for (const variant of ["merged", "split"])
it(`keeps recorded table glyph positions across equivalent runs: ${sample.name} ${variant} (${route})`, async () => {
  const {glyphs} = await convert(await fixture(`${sample.name}-${variant}`), route);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, expected] of sample.glyphs.entries()) {
    const glyph = glyphs[index]!;
    assert.equal(glyph.unicode, expected[0]);
    assert.equal(glyph.fontName.split("+").at(-1), expected[1]);
    assert.equal(glyph.fontSize, expected[2]);
    const color = Number(expected[3]);
    for (const [channel, value] of [glyph.color.r, glyph.color.g, glyph.color.b].entries())
      assert.ok(Math.abs(value - ((color >> (16 - 8 * channel)) & 255) / 255) < 0.00001);
    assert.ok(Math.abs(glyph.matrix[4] - Number(expected[4])) < 0.0001,
      `glyph ${index} x=${glyph.matrix[4]}, expected ${expected[4]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - Number(expected[5])) < 0.0001);
  }
});

it("keeps equivalent table glyph positions across one-byte storage chunks", async t => {
  const input = await fixture("Arial-boundaries-split"), whole = await convert(input, "command");
  const table = RetainedOfficeBlocks.prototype.table;
  let chunks = 0;
  t.mock.method(RetainedOfficeBlocks.prototype, "table", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof table>) {
    const retained = await table.call(this, ...args);
    if (!retained?.paragraphs) return retained;
    const paragraphs = retained.paragraphs.bind(retained);
    return {...retained, async *paragraphs(...args: Parameters<typeof paragraphs>) {
      for await (const paragraph of paragraphs(...args)) yield {...paragraph, text: (async function*() {
        for await (const bytes of paragraph.text) for (const byte of bytes) {chunks++; yield Uint8Array.of(byte);}
      })()};
    }};
  });
  const split = await convert(input, "command");
  assert.ok(chunks >= 18);
  for (const [index, glyph] of split.glyphs.entries()) {
    assert.equal(glyph.unicode, whole.glyphs[index]!.unicode);
    assert.ok(Math.abs(glyph.matrix[4] - whole.glyphs[index]!.matrix[4]) < 0.0001);
    assert.equal(glyph.baselineY, whole.glyphs[index]!.baselineY);
  }
  assert.deepEqual(split.paths, whole.paths);
});

for (const route of ["command", "sync"] as const)
for (const variant of ["merged", "split"])
it(`keeps actual table font-size changes distinct: ${variant} (${route})`, async () => {
  const {glyphs} = await convert(await fixture(`Arial-mixed-${variant}`), route);
  assert.equal(glyphs.length, mixed.length);
  // Compare ink within each real 12/8/12pt portion. The completed layout width
  // of mixed-size portions is independent of equivalent XML run boundaries.
  for (const [start, end] of [[0, 7], [7, 12], [12, 18], [18, mixed.length]] as const) {
    for (let index = start; index < end; index++) {
      const glyph = glyphs[index]!, expected = mixed[index]!;
      assert.equal(glyph.unicode, expected[0]);
      assert.equal(glyph.fontSize, expected[1]);
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(glyph.matrix[4] - glyphs[start]!.matrix[4] - (Number(expected[2]) - Number(mixed[start]![2]))) < 0.0001);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(expected[3])) < 0.0001);
    }
  }
});
