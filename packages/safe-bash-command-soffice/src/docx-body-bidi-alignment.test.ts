import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import measurements from "./fixtures/docx-body-bidi-alignment/metrics.json" with {type: "json"};

// Recorded actual Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 (LibreOfficeDev 24.8.8.0.0).
// Full-page pixels also agree at 144/288/720 DPI in the recorded diagnostic.
// The 20 recorded packages differ only in word/document.xml.
const source = new Uint8Array(await readFile(new URL("./fixtures/docx-body-bidi-alignment/body.docx", import.meta.url)));
const parts = readZipArchiveEntries(source);
const fixture = (name: string) => createStoredZipArchive({...Object.fromEntries(parts),
  "word/document.xml": new TextEncoder().encode(measurements.find(sample => sample.name === name)!.xml)});
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
for (const route of ["command", "sync"] as const)
for (const sample of measurements)
test(`shaped body integer-twip alignment: ${sample.name} (${route})`, async () => {
  const input = fixture(sample.name), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const page = pdf.getPage(0);
    assert.equal(pdf.pageCount, 1);
    assert.equal(page.width, sample.width);
    assert.equal(page.height, sample.height);
    const actual = page.evaluateDisplayList().glyphs.map(g => ({char: g.unicode,
      font: g.fontName.split("+").at(-1)!.replaceAll("-", ""), size: g.fontSize, x: g.matrix[4], y: g.baselineY}));
    assert.equal(actual.length, sample.glyphs.length);
    for (const [i, glyph] of actual.entries()) {
      const expected = sample.glyphs[i]!;
      assert.deepEqual({char: glyph.char, font: glyph.font, size: glyph.size},
        {char: expected.char, font: expected.font, size: expected.size});
      // Only floating-point addition noise is allowed, far below a PDF digit.
      assert.ok(Math.abs(glyph.x - expected.x) < 1e-9, `x=${glyph.x}, expected ${expected.x}`);
      assert.ok(Math.abs(glyph.y - expected.y) < 1e-9, `y=${glyph.y}, expected ${expected.y}`);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(),
      route === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
test(`shaped body preserves bounds and atomic output on ${failure}`, async t => {
  const input = source.slice(), saved = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>();
  let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    fs.createAnonymous = async (...params) => {const entry = await createAnonymous(...params); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...params) => {if (scratch.delete(params[1])) closed++; return release(...params);};
    const write = PagedStorage.prototype.write;
    let writes = 0;
    t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      if (++writes === 8) {
        if (failure === "storage failure") throw stopped;
        if (failure === "cancel conversion") controller.abort(stopped);
      }
      return write.call(this, position, bytes);
    });
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const operation = async () => createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "storage failure") assert.equal((await operation()).exitCode, 1);
    else await assert.rejects(operation, error => failure.endsWith("limit")
      ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === stopped);
    if (failure !== "input limit") assert.ok(writes >= 8, "reached retained conversion storage");
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
