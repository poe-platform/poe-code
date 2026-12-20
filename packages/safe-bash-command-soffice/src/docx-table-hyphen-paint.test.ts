import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import reference from "./fixtures/docx-table-hyphen-paint.json" with {type: "json"};

const source = await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url));
async function convert(xml: string, route: "command" | "sync", format = "pdf") {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return route === "sync" ? files.get(`/output/input.${format}`)! : await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

function glyphs(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
}

for (const route of ["command", "sync"] as const)
for (const sample of reference.samples)
it(`paints the recorded current-face hard hyphen: ${sample.name} (${route})`, async () => {
  const actual = glyphs(await convert(sample.xml, route));
  assert.equal(actual.length, sample.glyphs.length + "Second body paragraph.".length);
  for (const [index, expected] of sample.glyphs.entries()) {
    const glyph = actual[index]!;
    assert.equal(glyph.unicode, expected.text);
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.0001, `glyph ${index}: x=${glyph.matrix[4]}, expected ${expected.x}`);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.0001);
    assert.ok(Math.abs(glyph.advanceWidth - expected.width) < 0.0001);
    if (expected.outline) {
      assert.ok(glyph.outline);
      const outline = glyph.outline.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
        [key, typeof value === "number" ? Math.round((value - (key.startsWith("x") ? glyph.matrix[4] : glyph.baselineY)) / glyph.fontSize * 1e9) / 1e9 : value])));
      assert.deepEqual(outline, expected.outline, "painted outline, independently of extracted Unicode");
    }
  }
});

for (const route of ["command", "sync"] as const)
it(`keeps hard hyphens across equal XML runs and byte chunks (${route})`, async t => {
  const sample = reference.samples.find(sample => sample.name === "table-hyphen-12")!;
  const whole = glyphs(await convert(sample.xml, route));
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
  const properties = sample.xml.slice(sample.xml.indexOf("<w:rPr>"), sample.xml.indexOf("</w:rPr>") + "</w:rPr>".length);
  const boundary = `</w:t></w:r><w:r>${properties}<w:t xml:space="preserve">`;
  const split = glyphs(await convert(sample.xml.replace("HH‑HH", `H${boundary}H${boundary}‑${boundary}H${boundary}H`), route));
  if (route === "command") assert.ok(chunks > 5);
  assert.deepEqual(split.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]), whole.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]));
});

for (const route of ["command", "sync"] as const)
for (const name of ["arial-hyphen", "arial-hyphen-element"])
it(`preserves logical text, no-break behavior and alignment for ${name} (${route})`, async () => {
  const sample = reference.samples.find(sample => sample.name === name)!;
  const narrow = sample.xml.replaceAll('w:w="6000"', 'w:w="900"').replace('>A', '>xxxx A');
  const painted = glyphs(await convert(narrow, route));
  const marker = painted.findIndex(g => g.unicode === "-");
  const word = painted.slice(marker - 1, marker + 2);
  assert.equal(word.map(g => g.unicode).join(""), "A-Z");
  assert.equal(new Set(word.map(g => g.baselineY)).size, 1);
  assert.notEqual(word[0]!.baselineY, painted[0]!.baselineY);
  assert.equal(new TextDecoder().decode(await convert(sample.xml, route, "txt")).trim(), "A‑Z\nSecond body paragraph.");
  if (route === "command") {
    const editable = readZipArchiveEntries(await convert(sample.xml, route, "odt"));
    const document = parseXml(new TextDecoder().decode(editable.get("content.xml")), {retainContent: true});
    function text(node: XmlElement): string {
      return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
    }
    assert.ok(text(document).includes("A‑Z"));
  }
  const left = glyphs(await convert(sample.xml, route));
  for (const alignment of ["center", "right"]) {
    const aligned = glyphs(await convert(sample.xml.replace('w:val="left"', `w:val="${alignment}"`), route));
    const shift = aligned[0]!.matrix[4] - left[0]!.matrix[4];
    assert.ok(shift > 0);
    for (let index = 0; index < 3; index++) {
      assert.ok(Math.abs(aligned[index]!.matrix[4] - left[index]!.matrix[4] - shift) < 0.0001);
      assert.equal(aligned[index]!.baselineY, left[index]!.baselineY);
    }
    assert.deepEqual(aligned.slice(3), left.slice(3), "body rendering is unchanged by cell alignment");
  }
  const ordinaryXml = sample.xml.replaceAll("‑", "-").replace("<w:noBreakHyphen />", "<w:t>-</w:t>");
  const ordinary = glyphs(await convert(ordinaryXml, route));
  assert.equal(ordinary.slice(0, 3).map(g => g.unicode).join(""), "A-Z");
  assert.deepEqual(ordinary.slice(3).map(g => [g.unicode, g.outline, g.matrix, g.fontName, g.fontSize]),
    left.slice(3).map(g => [g.unicode, g.outline, g.matrix, g.fontName, g.fontSize]), "body rendering is unchanged by the hard hyphen");
});

for (const route of ["command", "sync"] as const)
it(`keeps the hard hyphen's styled face, size and baseline (${route})`, async () => {
  const sample = reference.samples.find(sample => sample.name === "times-hyphen")!;
  for (const properties of ['<w:b/><w:i/>', '<w:position w:val="6"/>', '<w:smallCaps/>']) {
    const xml = sample.xml.replace("<w:rPr>", `<w:rPr>${properties}`);
    const hard = glyphs(await convert(xml, route))[1]!;
    const ordinary = glyphs(await convert(xml.replace("‑", "-"), route))[1]!;
    assert.equal(hard.unicode, "-");
    assert.equal(hard.fontName, ordinary.fontName);
    assert.ok(hard.fontName.includes("LiberationSerif"));
    assert.equal(hard.fontSize, ordinary.fontSize);
    assert.equal(hard.baselineY, ordinary.baselineY);
    assert.equal(hard.advanceWidth, ordinary.advanceWidth);
  }
});
