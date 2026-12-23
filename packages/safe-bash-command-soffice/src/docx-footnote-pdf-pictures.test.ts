import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM lossless PDF
// image origins, in points from the page top. Fixtures omit unused package parts/styles.
const cases = [
  {mode: "inline", x: 154.45, y: 693.4, text: "1 Note before  Note after"},
  {mode: "paragraph", x: 90, y: 684.45, text: "1 Note before  Note after"},
  {mode: "image-only", x: 96.65, y: 693.4, text: "1"}
];
const fixture = (mode: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-footnote-pictures/footnote-${mode}.docx`, import.meta.url)));
const filter = 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}';

async function convert(input: Uint8Array, route: "command" | "async" | "sync" | "file" = "command") {
  const backing = createMemoryFuseFileSystem(), handles = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(backing, "/input.docx", input);
    const args = ["--headless", "--convert-to", filter, "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal(handles.size, 0);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), original);
    if (route === "command" || route === "file")
      assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(backing, "/input.pdf"));
  } finally {await backing.destroy();}
}

for (const expected of cases) it(`renders a transparent PNG in its footnote (${expected.mode})`, async () => {
  const input = fixture(expected.mode), pdf = await convert(input);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body after" + expected.text);
  assert.equal(display.images.length, 1);
  const image = display.images[0]!;
  assert.deepEqual([image.width, image.height], [80, 40]);
  assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
  assert.ok(Math.abs(image.matrix[4]! - expected.x) < 0.01, `image x: ${image.matrix[4]}`);
  assert.ok(Math.abs(792 - image.matrix[5]! - 24 - expected.y) < 0.01, `image top: ${792 - image.matrix[5]! - 24}`);
  assert.deepEqual(image.decodedRgba, decodePngImage(readZipArchiveEntries(input).get("word/media/image1.png")!).data);
  assert.ok(display.glyphs.slice(24).every(glyph => glyph.baselineY < 130), "note text stays at the page bottom");
});

for (const route of ["async", "sync", "file"] as const) it(`renders footnote pictures through the ${route} API`, async () => {
  const display = (await convert(fixture("inline"), route)).getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 1);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body after1 Note before  Note after");
});

it("keeps ordinary text-only footnotes", async () => {
  const display = (await convert(fixture("plain"))).getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 0);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body after1 Note before Plain control Note after");
  assert.equal(display.glyphs[24]!.fontSize, 12, "automatic note number inherits the paragraph size");
});

it("resolves pictures relative to the note part and keeps each image with its own numbered note", async () => {
  const entries = readZipArchiveEntries(fixture("inline")), encode = (text: string) => new TextEncoder().encode(text);
  const note = new TextDecoder().decode(entries.get("word/footnotes.xml"));
  const start = note.indexOf('<w:footnote w:id="1">'), end = note.indexOf("</w:footnote>", start) + "</w:footnote>".length;
  entries.set("word/notes/footnotes.xml", encode(note.replace("</w:footnotes>", note.slice(start, end).replace('w:id="1"', 'w:id="9"') + "</w:footnotes>")));
  entries.set("word/notes/_rels/footnotes.xml.rels", encode(new TextDecoder().decode(entries.get("word/_rels/footnotes.xml.rels")).replace('Target="media/', 'Target="../media/')));
  entries.delete("word/footnotes.xml"); entries.delete("word/_rels/footnotes.xml.rels");
  entries.set("word/_rels/document.xml.rels", encode(new TextDecoder().decode(entries.get("word/_rels/document.xml.rels")).replace('Target="footnotes.xml"', 'Target="notes/footnotes.xml"')));
  entries.set("[Content_Types].xml", encode(new TextDecoder().decode(entries.get("[Content_Types].xml")).replace('/word/footnotes.xml', '/word/notes/footnotes.xml')));
  const body = new TextDecoder().decode(entries.get("word/document.xml"));
  const paragraph = body.slice(body.indexOf("<w:p>"), body.indexOf("</w:p>") + "</w:p>".length);
  entries.set("word/document.xml", encode(body.replace("<w:sectPr", paragraph.replace('w:id="1"', 'w:id="9"') + "<w:sectPr")));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries))), display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body afterBody before 2 Body after1 Note before  Note after2 Note before  Note after");
  assert.equal(display.images.length, 2);
  assert.ok(display.images[0]!.matrix[5]! > display.images[1]!.matrix[5]!, "notes remain in reference order");
  for (const image of display.images) assert.ok(image.matrix[5]! < 130, "pictures stay inside the footnote area");
});

for (const failure of ["missing relationship", "external relationship", "duplicate relationship", "effect", "invalid PNG", "output limit", "cancellation"] as const)
it(`keeps input and prior output intact on footnote picture ${failure}`, async t => {
  const entries = readZipArchiveEntries(fixture("inline")), encode = (text: string) => new TextEncoder().encode(text);
  const relPath = "word/_rels/footnotes.xml.rels", rels = new TextDecoder().decode(entries.get(relPath));
  if (failure === "missing relationship") entries.delete(relPath);
  if (failure === "external relationship") entries.set(relPath, encode(rels.replace('Target="media/image1.png"', 'TargetMode="External" Target="https://example.invalid/image.png"')));
  if (failure === "duplicate relationship") entries.set(relPath, encode(rels.replace("</Relationships>", rels.slice(rels.indexOf("<Relationship "), rels.indexOf("/>") + 2) + "</Relationships>")));
  if (failure === "effect") entries.set("word/footnotes.xml", encode(new TextDecoder().decode(entries.get("word/footnotes.xml")).replace("<a:stretch>", "<a:grayscl/><a:stretch>")));
  if (failure === "invalid PNG") entries.set("word/media/image1.png", entries.get("word/media/image1.png")!.subarray(0, 16));
  const input = createStoredZipArchive(Object.fromEntries(entries)), previous = encode("previous PDF"), backing = createMemoryFuseFileSystem(), handles = new Set<unknown>();
  const controller = new AbortController();
  if (failure === "cancellation") {
    const read = PagedStorage.prototype.read;
    let reads = 0;
    t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
      if (++reads === 100) controller.abort();
      return read.call(this, position, length);
    });
  }
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); handles.add(entry.fh);
      return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", previous);
    let stderr = "";
    const execute = () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "output limit" || failure === "cancellation") await assert.rejects(async () => execute(), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {assert.equal((await execute()).exitCode, 1); assert.ok(stderr.includes("conversion failed"), stderr);}
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
