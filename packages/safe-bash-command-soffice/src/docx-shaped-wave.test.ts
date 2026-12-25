import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import references from "./fixtures/docx-shaped-wave.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const run = (text: string, kind = "wave", family = "Arial", size = 12, kern = 2, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/><w:kern w:val="${kern}"/>${properties.includes("<w:u ") ? "" : `<w:u w:val="${kind}"/>`}${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(body: string) {
  return createStoredZipArchive({
    "[Content_Types].xml": encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)
  });
}
async function convert(body: string, route: "sync" | "command" = "sync") {
  const input = document(body), original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let bytes: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    bytes = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      bytes = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}
function coordinates(actual: readonly number[], expected: readonly number[]) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]!) < 0.00002, `${value} != ${expected[index]}`));
}

// Recorded actual LibreOfficeDev 24.8.8.0.0 WASM, converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The JSON retains
// source PDF SHA-256, every curve control point, and the true glyph origins.
// Two shaped-wave targets plus fourteen command/kerning-off/dotted controls.
for (const route of ["sync", "command"] as const) for (const sample of references)
it(`matches recorded ${sample.family} ${sample.kind} kern=${sample.kern} (${route})`, async () => {
  const actual = await convert(run("A123B", sample.kind, sample.family, sample.size, sample.kern), route);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "A123B");
  for (const [index, glyph] of actual.glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), sample.font);
    assert.equal(glyph.fontSize, sample.size);
    coordinates(glyph.matrix, [1, 0, 0, 1, ...sample.glyphs[index]!]);
  }
  assert.equal(actual.paths.length, 1);
  const path = actual.paths[0]!;
  assert.equal(path.strokeWidth, sample.strokeWidth);
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
  assert.deepEqual(path.dashArray ?? [], sample.dashArray);
  assert.equal(path.dashPhase ?? 0, 0);
  assert.equal(path.lineCap ?? 0, 0);
  assert.equal(path.segments.length, sample.segments.length);
  path.segments.forEach((segment, index) => {
    assert.equal(segment.kind, index === 0 ? "move" : sample.kind === "wave" ? "cubic" : "line");
    assert.ok(segment.kind === "move" || segment.kind === "line" || segment.kind === "cubic");
    coordinates(segment.kind === "cubic" ? [segment.x1, segment.y1, segment.x2, segment.y2, segment.x, segment.y] : [segment.x, segment.y], sample.segments[index]!);
  });
  if (route === "sync" && sample.kern) coordinates(path.strokeMatrix!, sample.matrix);
});

it("keeps real pair kerning and equivalent run splits while painting one complete wave", async () => {
  const plain = await convert(run("AVAVAV", "none"));
  const actual = await convert(run("AVAVAV"));
  const unkerned = await convert(run("AVAVAV", "wave", "Arial", 12, 0));
  assert.deepEqual(actual.glyphs, plain.glyphs);
  assert.ok(actual.glyphs.at(-1)!.matrix[4] < unkerned.glyphs.at(-1)!.matrix[4] - 4);
  assert.equal(actual.paths.length, 1);
  const path = actual.paths[0]!, start = path.segments[0]!, end = path.segments.at(-1)!;
  assert.ok(start.kind === "move" && end.kind === "cubic");
  // (8196 advance units - 760 pair units) * 12 / 2048 = 43.5703125pt.
  // A 43.5pt device width needs seventeen 2.6pt half-waves, not nineteen.
  assert.equal(path.segments.length, 18);
  coordinates([end.x - start.x], [44.2]);
  const split = await convert(run("AV") + run("AVAV"));
  assert.deepEqual(split.glyphs, actual.glyphs);
  assert.deepEqual(split.paths, actual.paths);
});

for (const [text, count] of [["AV AV", 1], ["AV\u00a0AV AV", 3]] as const)
it(`keeps shaped wave painting portions for ${JSON.stringify(text)}`, async () => {
  const actual = await convert(run(text));
  assert.deepEqual(actual.glyphs, (await convert(run(text, "none"))).glyphs);
  assert.equal(actual.paths.length, count);
  const starts = count === 1 ? [0] : [0, 2, 3];
  actual.paths.forEach((path, index) => {
    const start = path.segments[0]!, curve = path.segments[1]!;
    assert.ok(start.kind === "move" && curve.kind === "cubic");
    coordinates([start.x], [actual.glyphs[starts[index]!]!.matrix[4]]);
    assert.ok(curve.y2 > start.y, "each real portion restarts upwards");
  });
});

for (const [name, family, properties, separator] of [
  ["font", "Courier New", "", ""],
  ["text color", "Arial", '<w:color w:val="0000FF"/>', ""],
  ["underline color", "Arial", '<w:u w:val="wave" w:color="0000FF"/>', ""],
  ["baseline", "Arial", '<w:position w:val="4"/>', ""],
  ["line", "Arial", "", "</w:p><w:p>"],
  ["plain gap", "Arial", "", run(" gap ", "none")]
] as const)
it(`preserves shaped wave ${name} boundaries`, async () => {
  const actual = await convert(run("AV AV") + separator + run("AV AV", "wave", family, 12, 2, properties));
  const dotted = await convert(run("AV AV", "dotted") + separator
    + run("AV AV", "dotted", family, 12, 2, properties.replace('w:val="wave"', 'w:val="dotted"')));
  assert.deepEqual(actual.glyphs, dotted.glyphs);
  assert.equal(actual.paths.length, 2);
  const first = actual.paths[0]!, second = actual.paths[1]!;
  const start = first.segments[0]!, next = second.segments[0]!;
  assert.ok(start.kind === "move" && next.kind === "move");
  assert.ok(name === "line" ? start.y > next.y : start.x < next.x);
  if (name === "plain gap") {
    const end = first.segments.at(-1)!;
    assert.ok(end.kind === "cubic" && end.x < next.x, "the first wave cannot bridge the plain gap");
  }
  if (name.includes("color")) assert.deepEqual(second.strokeColor, {r: 0, g: 0, b: 1});
});

it("keeps complex shaped-wave paragraph limits and synchronous output atomic", () => {
  const input = document(run("AVא".repeat(21846))), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /paragraph working limit/);
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
});
