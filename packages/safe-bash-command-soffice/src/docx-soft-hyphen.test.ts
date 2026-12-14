import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-soft-hyphen/reference.json" with {type: "json"};
import breaks from "./fixtures/docx-soft-hyphen/breaks.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM; no live reference runtime.
const source = await readFile(new URL("./fixtures/docx-soft-hyphen/body.docx", import.meta.url));
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(sample.xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of breaks)
if (route === "sync" || route === "async" || sample.id === "body-discretionary-hyphen-05")
it(`fits discretionary body breaks: ${sample.id} (${route})`, async () => {
  const wide = reference.find(value => value.id === `body-discretionary-hyphen-${String(Number(sample.id.split("-").at(-1)) - (sample.mode === "plain" ? 6 : 4)).padStart(2, "0")}`)!;
  let xml = wide.xml.replace('w:right="1800"', `w:right="${10440 - sample.widthTwips}"`);
  if (sample.mode === "plain") xml = xml.replace("&#173;", "");
  const glyphs = await convert(fixture({...wide, xml}), route);
  // Writer retains a trailing space text operator on the plain control's first line.
  const expectedGlyphs = sample.glyphs.filter(glyph => sample.mode !== "plain" || glyph[0] !== " ");
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expectedGlyphs.map(glyph => glyph[0]).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    const expected = expectedGlyphs[index]!;
    assert.equal(glyph.fontName.split("+").at(-1), expected[1]);
    assert.equal(glyph.fontSize, expected[2]);
    const origin = expected[3] as number[];
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.06, `glyph ${index}: ${glyph.matrix[4]}, expected ${origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - origin[1]!) < 0.0001);
  }
});

for (const route of ["sync", "async"] as const)
for (const [content, width, expected] of [
  ["Keep Alpha&#173;Beta", 1250, ["Keep", "AlphaBeta"]],
  ["Keep Al&#173;pha&#173;Beta", 1341, ["Keep Alpha-", "Beta"]],
  ["Keep Alpha&#173;&#173;Beta&#173;", 1341, ["Keep Alpha-", "Beta"]],
  ["Keep Alpha&#173; Beta", 1341, ["Keep Alpha", "Beta"]],
] as const)
it(`selects a fitting discretionary boundary: ${content}, ${width} (${route})`, async () => {
  const sample = reference[0]!;
  const xml = sample.xml.replace("Keep Alpha&#173;Beta", content).replace('w:right="1800"', `w:right="${10440 - width}"`);
  const glyphs = await convert(fixture({...sample, xml}), route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(value => value.trim()), expected);
});


for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of reference)
if (route === "sync" || route === "async" || sample.id === "body-discretionary-hyphen-01")
it(`omits unbroken soft hyphens at retained portion boundaries: ${sample.id} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.unicode, expected[0]);
    assert.equal(glyph.fontName.split("+").at(-1), expected[1]);
    assert.equal(glyph.fontSize, expected[2]);
    const origin = expected[3] as number[];
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - origin[1]!) < 0.0001);
  }
});

for (const failure of ["limit", "cancel", "storage"] as const)
it(`preserves soft hyphen source and output on ${failure}`, async t => {
  const sample = reference[0]!;
  const input = fixture({...sample, xml: sample.xml.replace('w:right="1800"', 'w:right="9099"')}), fs = createMemoryFuseFileSystem();
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}},
      signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1000} : {}
    });
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "async"] as const)
it(`keeps an unbroken soft hyphen word fitted without glyph advance (${route})`, async () => {
  const sample = reference[0]!;
  // The visible text fits in 88 pt; adding a painted hyphen would wrap Beta.
  const xml = sample.xml.replace('w:right="1800"', 'w:right="8680"');
  const glyphs = await convert(fixture({...sample, xml}), route);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Keep AlphaBeta");
  assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 1);
});

for (const route of ["sync", "async"] as const)
it(`retains boundaries across leading, repeated, and trailing soft hyphens (${route})`, async () => {
  const sample = reference[0]!;
  const xml = sample.xml.replace('Keep Alpha&#173;Beta', '&#173;Keep Alpha&#173;&#173;Beta&#173;');
  const glyphs = await convert(fixture({...sample, xml}), route);
  const expected = await convert(fixture(sample), route);
  assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.matrix[4], glyph.baselineY]),
    expected.map(glyph => [glyph.unicode, glyph.matrix[4], glyph.baselineY]));
});

it("keeps the literal soft hyphen in editable and text exports", async () => {
  const input = fixture(reference[0]!), files = new Map([["/input.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "txt", "/input.docx"], files)).exitCode, 0);
  assert.equal(new TextDecoder().decode(files.get("/input.txt")).trim(), "Keep Alpha\u00adBeta");
  assert.deepEqual(files.get("/input.docx"), input);
});
