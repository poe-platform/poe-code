import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/docx-feff-underline/wasm.json" with {type: "json"};

type Sample = typeof recorded.samples[number];
const encode = (text: string) => new TextEncoder().encode(text);
function document(sample: Sample, split = false) {
  return createStoredZipArchive(Object.fromEntries(Object.entries(sample.entries).map(([name, index]) => {
    let value = recorded.parts[index as number]!;
    if (split && name === "word/document.xml") value = value.replaceAll("\ufeffBeta", '\ufeff</w:t></w:r><w:r><w:rPr/><w:t>Beta');
    return [name, encode(value)];
  })));
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).width, 612);
    assert.equal(pdf.getPage(0).height, 792);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
function check(display: Awaited<ReturnType<typeof convert>>, sample: Sample) {
  const visible = display.glyphs.filter(glyph => glyph.unicode.trim());
  assert.equal(visible.length, sample.glyphs.length);
  for (const [index, glyph] of visible.entries()) {
    const expected = sample.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName.split("+").at(-1), glyph.fontSize], expected.slice(0, 3));
    assert.ok(Math.abs(glyph.matrix[4] - (expected[3] as number)) < 0.001);
    assert.ok(Math.abs(glyph.baselineY - (expected[4] as number)) < 0.001);
    assert.deepEqual(Object.values(glyph.color).map(value => Math.round(value * 255)), expected[5]);
  }
  const strokes = display.paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(end.y, start.y);
    return [...[start.x, end.x, start.y, path.strokeWidth].map(value => Math.round(value * 1000) / 1000),
      ...Object.values(path.strokeColor!).map(value => Math.round(value * 255))];
  });
  assert.deepEqual(strokes, sample.strokes, "complete ordered stroke geometry, including overlapping FEFF portions");
}

// Original leading/plain/middle inputs plus split, colored, off-origin, suffix,
// repeated and manual-break portions recorded from the same Matbee WASM.
// Actual Matbee WASM recordings only; no live/native oracle in maintained tests.
for (const route of ["command", "sync"] as const)
for (const sample of recorded.samples)
it(`selects the starting portion's underline font: ${sample.name} (${route})`, async () => {
  check(await convert(document(sample), route), sample);
});
for (const route of ["async", "file"] as const)
it(`retains fallback underline metrics through ${route}`, async () => {
  const sample = recorded.samples.find(sample => sample.name === "control-underline-context-Courier-New-feff-size24")!;
  check(await convert(document(sample), route), sample);
});
for (const route of ["command", "sync"] as const)
for (const name of ["leading-control-underline-Times-New-Roman-feff", "Arial-repeated", "Arial-colored", "Arial-offset"])
it(`retains FEFF portions across split runs and UTF-8 chunks: ${name} (${route})`, async t => {
  const sample = recorded.samples.find(sample => sample.name === name)!;
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  check(await convert(document(sample, true), route), sample);
});

it("keeps leading FEFF editable without changing the original DOCX", async () => {
  const input = document(recorded.samples[1]!), original = input.slice(), files = new Map([["/input.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "txt", "/input.docx"], files)).exitCode, 0);
  assert.equal(new TextDecoder("utf-8", {ignoreBOM: true}).decode(files.get("/input.txt")), "\ufeff\ufeffBeta\nReset\n\ufeffBeta\n");
  assert.deepEqual(files.get("/input.docx"), original);
});
for (const failure of ["input limit", "output limit", "cancel", "storage"] as const)
it(`keeps source, existing output and cleanup on ${failure}`, async t => {
  const input = document(recorded.samples[5]!), original = input.slice(), previous = encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel underline"), write = PagedStorage.prototype.write;
  let injected = false;
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel" || failure === "storage") t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, offset: number, bytes: Uint8Array) {
      if (new TextDecoder().decode(bytes).includes("LiberationMono")) {
        injected = true;
        if (failure === "cancel") controller.abort(reason);
        else throw new Error("font storage failed");
      }
      return write.call(this, offset, bytes);
    });
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write() {}},
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel" || failure === "storage") assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
