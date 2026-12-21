import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import edges from "./fixtures/courier-line-fit/edges.json" with {type: "json"};
import margins from "./fixtures/courier-line-fit/margins.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(text: string, margin: number, family = "Courier New", size = 18) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-right="${margin}pt"/><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" fo:color="#3466A3"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">${text}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync", extension = "odt") {
  const source = `/input.${extension}`, original = input.slice(), previous = encode("previous PDF");
  const args = ["--headless", "--convert-to", "pdf", source];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([[source, input], ["/input.pdf", previous]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get(source), original);
    assert.deepEqual([...files.keys()], [source, "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, source, input); await writeFuseFile(fs, "/input.pdf", previous);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, source), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [source.slice(1), "input.pdf"].sort());
      output = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  assert.deepEqual([page.width, page.height], [612, 792]);
  return page.evaluateDisplayList();
}
function check(display: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>, lines: string[], size: number, courier = true) {
  const {glyphs, images, paths} = display;
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.deepEqual(baselines.map(y => glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join("").trimEnd()), lines);
  assert.equal(images.length, 0); assert.equal(paths.length, 0);
  for (const glyph of glyphs) {
    assert.equal(glyph.fontSize, size);
    assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [52, 102, 163]);
    if (courier) assert.equal(glyph.fontName.split("+").at(-1), "LiberationMono");
  }
  if (courier) for (const [index, y] of baselines.entries()) {
    assert.ok(Math.abs(y - (792 - (size === 18 ? 69 : 64) - index * (size === 18 ? 20.4 : 13.6))) < 0.001);
    const line = glyphs.filter(g => g.baselineY === y);
    for (const [i, glyph] of line.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - (54.1 + i * size * 0.6)) < 0.002, "PDF paint keeps 600/1000 advances");
    }
  }
}
// Recorded actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM.
// Full portions and GetTextBreak differ at 432.05pt: 40 fits, 41 cuts 39/2.
for (const sample of edges) for (const route of ["command", "sync"] as const)
it(`Courier whole portion / long-word fit ${sample.name} (${route})`, async () => {
  check(await convert(document(sample.text, 504 - sample.width), route), sample.lines, 18);
});
for (const sample of edges.filter(row => [432, 432.05, 432.1].includes(row.width) && ["solid40", "solid41"].some(prefix => row.name.startsWith(prefix))))
it(`reference DOCX Courier fit ${sample.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/courier-line-fit/${sample.name}.docx`, import.meta.url)));
  check(await convert(input, "command", "docx"), sample.lines, 18);
});
for (const sample of margins) for (const route of ["command", "sync"] as const)
it(`${sample.family} recorded right margin ${sample.margin}pt (${route})`, async () => {
  check(await convert(document("One two three four five six seven eight nine ten. ".repeat(5), sample.margin, sample.family, 12), route), sample.lines, 12, sample.family === "Courier New");
});

for (const failure of ["output limit", "storage", "cancel publication"] as const)
it(`Courier narrow fitting preserves atomic output on ${failure}`, async t => {
  const input = document("M".repeat(41), 71.95), original = input.slice();
  const previous = encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const stopped = new Error(failure), write = PagedStorage.prototype.write;
  let writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw stopped;
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    let diagnostic = "";
    const operation = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (failure === "storage") {
      assert.equal((await operation()).exitCode, 1); assert.ok(diagnostic.includes("storage"), diagnostic);
    } else await assert.rejects(operation, failure === "cancel publication" ? (error: unknown) => error === stopped : /Output byte limit exceeded/);
    assert.ok(writes > 0);
    if (failure === "cancel publication") assert.ok(published > 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
