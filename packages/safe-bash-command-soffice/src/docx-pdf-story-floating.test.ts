import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {docxStoryLayout, type DocxStories} from "./docx-stories.js";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const fixture = (kind: string, mode: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-floating/story-floating-${kind}-${mode}.docx`, import.meta.url)));
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

it("keeps the unsupported synchronous PDF consumer explicit and atomic", () => {
  const input = fixture("header", "anchor0"), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/source.docx", input], ["/source.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("Unsupported DOCX header/footer image"), result.stderr);
  assert.deepEqual(files.get("/source.pdf"), previous); assert.deepEqual(files.get("/source.docx"), input);
});

it("selects floating pictures with first/even stories and keeps table anchors page-relative", () => {
  const picture = (image: number) => ({image, width: 48, height: 24, pagePosition: {x: 96, y: 36}});
  const stories: DocxStories<number> = {
    header: [picture(1)], footer: [picture(2)],
    first: {header: [], footer: [picture(3)]},
    even: {header: [{row: [{width: 432, parts: [picture(4)]}]}], footer: []},
    margins: {top: 72, bottom: 72, left: 72, right: 72, header: 36, footer: 36}
  };
  for (const [page, sectionPage, expected] of [[1, 1, [3]], [2, 2, [4]], [3, 3, [1, 2]], [4, 1, [3]]] as const) {
    const layout = docxStoryLayout(612, 792, stories, page, 4, page, stories.margins, sectionPage);
    assert.deepEqual(layout.floatingImages.map(part => part.image), expected);
    for (const part of layout.floatingImages) assert.deepEqual(part.pagePosition, {x: 96, y: 36});
  }
});

// Recorded LibreOffice WASM 24.8.8: both behindDoc values put the same
// 48x24pt image at x=96, y=35.95/743.95 on every page, behind story text.
for (const kind of ["header", "footer"]) for (const mode of ["anchor0", "anchor1"]) it(`paints ${kind} ${mode} pictures on both PDF pages without moving text`, async () => {
  const input = fixture(kind, mode), original = input.slice();
  const files = new Map([["/source.docx", input]]), control = new Map([["/source.docx", fixture(kind, "none")]]);
  const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await runSofficeCli(args, control)).exitCode, 0);
  const pdf = PdfDocument.load(files.get("/source.pdf")!), plain = PdfDocument.load(control.get("/source.pdf")!);
  const png = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  const pixels = decodePng(png).data;
  assert.equal(pdf.pageCount, 2);
  for (let index = 0; index < pdf.pageCount; index++) {
    const display = pdf.getPage(index).evaluateDisplayList();
    assert.equal(display.images.length, 1);
    assert.deepEqual(display.images[0]!.matrix, [48, 0, 0, 24, 96, kind === "header" ? 732.05 : 24.05]);
    assert.deepEqual(display.images[0]!.decodedRgba, pixels);
    const paint = display.operations!;
    assert.ok(paint.findIndex(op => op.kind === "image") < paint.findIndex(op => op.kind === "glyph"), "both behindDoc values paint below header/footer and body text");
    const glyphs = (page: ReturnType<typeof pdf.getPage>) => page.evaluateDisplayList().glyphs.map(glyph => [glyph.unicode, glyph.matrix]);
    assert.deepEqual(glyphs(pdf.getPage(index)), glyphs(plain.getPage(index)), "floating pictures reserve no inline width or height");
  }
  assert.deepEqual(input, original);
});

for (const [before, after] of [
  ['relativeFrom="page"', 'relativeFrom="margin"'],
  ['<wp:wrapNone/>', '<wp:wrapSquare wrapText="bothSides"/>'],
  ['<a:xfrm>', '<a:xfrm rot="60000">']
] as const) it(`keeps unsupported PDF story placement/effect explicit: ${after}`, async () => {
  const entries = readZipArchiveEntries(fixture("header", "anchor0")), path = "word/audit-header.xml";
  const xml = decode(entries.get(path)!); assert.ok(xml.includes(before!));
  entries.set(path, new TextEncoder().encode(xml.replace(before, after)));
  const input = createStoredZipArchive(Object.fromEntries(entries)), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/source.docx", input], ["/source.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("Unsupported DOCX"), result.stderr);
  assert.deepEqual(files.get("/source.pdf"), previous); assert.deepEqual(files.get("/source.docx"), input);
});

for (const mode of ["success", "write", "cancel", "budget"] as const) it(`keeps floating PDF source/output atomic and cleans scratch storage on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("footer", "anchor1"), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.pdf", previous);
  const controller = new AbortController(), failure = new Error(mode);
  let chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => target.publish!(args[0], args[1], (async function* () {
      for await (const bytes of args[2]) {
        chunks++; assert.ok(bytes.length <= 16384);
        if (mode === "write") throw failure;
        if (mode === "cancel") controller.abort(failure);
        yield bytes;
      }
    })(), args[3]);
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  const args = ["--headless", "--convert-to", "pdf", "/source.docx"], stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  if (mode === "success") {
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0); assert.ok(chunks);
    assert.equal(PdfDocument.load(await readFuseFile(fs, "/source.pdf")).getPage(1).evaluateDisplayList().images.length, 1);
  } else {
    await assert.rejects(runSofficeFileCli(args, {filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout, stderr}), error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.pdf"), previous);
  }
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
});
