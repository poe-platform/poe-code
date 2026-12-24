import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM lossless PDF
// image origins in points from the page top (one-twip rendering tolerance).
// Fixtures retain source content and omit unused package parts/styles.
const cases = [
  {mode: "inline", x: 154.45, y: 99.55, text: "1 Note before  Note after"},
  {mode: "paragraph", x: 90, y: 113.35, text: "1 Note beforeNote after"},
  {mode: "image-only", x: 96.65, y: 99.55, text: "1"}
];
const fixture = (mode: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-endnote-pictures/${mode}.docx`, import.meta.url)));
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

for (const route of ["command", "sync"] as const) for (const expected of cases) it(`renders a transparent PNG in its endnote (${expected.mode}, ${route})`, async () => {
  const input = fixture(expected.mode), pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  // Paragraph separators can be emitted as spacing glyphs; image geometry is checked below.
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), ("Body before 1 Body after" + expected.text).replaceAll(" ", ""));
  assert.equal(display.images.length, 1);
  const image = display.images[0]!;
  assert.deepEqual([image.width, image.height], [80, 40]);
  assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
  assert.ok(Math.abs(image.matrix[4]! - expected.x) < 0.01, `image x: ${image.matrix[4]}`);
  assert.ok(Math.abs(792 - image.matrix[5]! - 24 - expected.y) < 0.06, `image top: ${792 - image.matrix[5]! - 24}`);
  assert.deepEqual(image.decodedRgba, decodePngImage(readZipArchiveEntries(input).get("word/media/image1.png")!).data);
  assert.ok(display.glyphs.slice(24).every(glyph => glyph.baselineY > 630 && glyph.baselineY < 700), "endnote text follows the body");
});

for (const route of ["async", "file"] as const) it(`renders endnote pictures through the ${route} API`, async () => {
  const display = (await convert(fixture("inline"), route)).getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 1);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body after1 Note before  Note after");
});

for (const route of ["command", "sync"] as const) it(`keeps ordinary text-only endnotes (${route})`, async () => {
  const display = (await convert(fixture("plain"), route)).getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 0);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body after1 Note before Plain control Note after");
  assert.equal(display.glyphs[24]!.fontSize, 12);
});

for (const route of ["command", "sync"] as const) it(`keeps ordinary body pictures (${route})`, async () => {
  const input = fixture("body"), display = (await convert(input, route)).getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 1);
  assert.deepEqual(display.images[0]!.matrix.slice(0, 4), [48, 0, 0, 24]);
  assert.deepEqual(display.images[0]!.decodedRgba, decodePngImage(readZipArchiveEntries(input).get("word/media/image1.png")!).data);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before  Body after");
});

for (const route of ["command", "file"] as const) for (const failure of ["output limit", "cancel publication"] as const)
it(`keeps endnote picture output atomic on ${failure} (${route})`, async () => {
  const input = fixture("inline"), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("stop endnote picture publication");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!;
    let publishing = false;
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        publishing = true;
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(reason);
        yield bytes;
      }
    })(), options);
    const args = ["--headless", "--convert-to", filter, "/input.docx"], limits = failure === "output limit" ? {maxOutputBytes: 1} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}),
    failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === reason);
    if (failure === "cancel publication") assert.ok(publishing);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["command", "sync"] as const) it(`resolves image relationships relative to the endnote part (${route})`, async () => {
  const display = (await convert(fixture("nested"), route)).getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 1);
  assert.deepEqual(display.images[0]!.matrix.slice(0, 4), [48, 0, 0, 24]);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body after1 Note before  Note after");
});
