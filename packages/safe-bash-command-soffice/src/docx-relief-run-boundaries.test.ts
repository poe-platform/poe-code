import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-relief-run-boundaries/wasm.json" with {type: "json"};

const entries = Object.fromEntries(readZipArchiveEntries(await readFile(new URL("./fixtures/docx-relief-font-paint/plain.docx", import.meta.url))));
function document(font: string, variant: string, merged = false, bidi = false): Uint8Array {
  const first = variant.startsWith("imprint") || variant === "same-imprint" ? "imprint" : "emboss";
  const second = variant.startsWith("same-") || variant === "emboss-color" ? first : variant.split("-")[1]!;
  const run = (effect: string, color: string, text: string) => `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="24"/><w:color w:val="${color}"/>${effect === "normal" ? "" : `<w:${effect}/>`}</w:rPr><w:t>${text}</w:t></w:r>`;
  const xml = new TextDecoder().decode(entries["word/document.xml"]);
  const start = xml.indexOf("<w:r>"), end = xml.indexOf("</w:r>", start) + "</w:r>".length;
  const runs = merged ? run(first, "000000", "tttttttt") : run(first, "000000", "tttt") + run(second, variant === "emboss-color" ? "3466A3" : "000000", "tttt");
  return createStoredZipArchive({...entries, "word/document.xml": new TextEncoder().encode((xml.slice(0, start) + runs + xml.slice(end)).replace("<w:pPr>", `<w:pPr>${bidi ? "<w:bidi/>" : ""}`))});
}
async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.equal(page.extractText().trim(), "tttttttt", "one semantic text copy");
    return page;
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2: two equal runs and four real formatting
// boundaries per font. Ordered glyph records also protect geometry and colors.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of route === "command" || route === "sync" ? reference : reference.slice(0, 2))
it(`keeps relief portions across ${sample.font} ${sample.variant} runs (${route})`, async () => {
  const page = await convert(document(sample.font, sample.variant), route), display = page.evaluateDisplayList();
  assert.equal(display.paths.length, 0, "use font glyphs for both relief passes");
  const glyphs = display.glyphs;
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const [text, font, size, color, origin] = sample.glyphs[index]! as [string, string, number, number[], number[]];
    assert.equal(glyph.unicode, text); assert.equal(glyph.fontName, font); assert.equal(glyph.fontSize, size);
    assert.deepEqual(Object.values(glyph.color).map(value => Math.round(value * 255)), color.map(value => Math.round(value * 255)), `paint ${index}`);
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.001, `glyph ${index} x`);
    assert.ok(Math.abs(page.height - glyph.baselineY - origin[1]!) < 0.001, `glyph ${index} y`);
  }
  if (sample.variant.startsWith("same-")) {
    const single = await convert(document(sample.font, sample.variant, true), route);
    const records = (value: typeof page) => value.evaluateDisplayList().glyphs.map(g => [g.charCode, g.fontName, g.fontSize, g.color, g.matrix, g.actualText]);
    assert.deepEqual(records(page), records(single), "splitting equivalent runs preserves both passes and glyph IDs");
  }
});

for (const route of ["command", "sync"] as const)
for (const variant of ["same-emboss", "same-imprint", "emboss-imprint", "imprint-emboss", "emboss-color", "emboss-normal"])
it(`preserves shaped relief boundaries for ${variant} (${route})`, async () => {
  const page = await convert(document("Arial", variant, false, true), route);
  const shadows = page.evaluateDisplayList().glyphs.map(g => g.actualText === "");
  const pass = [...Array<boolean>(4).fill(true), ...Array<boolean>(4).fill(false)];
  assert.deepEqual(shadows, variant.startsWith("same-") ? [...Array<boolean>(8).fill(true), ...Array<boolean>(8).fill(false)]
    : [...pass, ...(variant === "emboss-normal" ? Array<boolean>(4).fill(false) : pass)]);
});

for (const mode of ["success", "read-failure", "cancel"] as const)
it(`keeps relief storage bounded and retires it on ${mode}`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {RetainedPdf} = await import("./retained-pdf-storage.js");
  const backing = createMemoryFuseFileSystem(), fs = {...backing, createAnonymous: backing.createAnonymous!}, controller = new AbortController();
  const input = document("Arial", "same-imprint"), saved = new TextEncoder().encode("existing PDF"), failure = new Error("relief interrupted");
  const handles = new Set<unknown>();
  const create = fs.createAnonymous!, release = fs.release, read = PagedStorage.prototype.read, flush = RetainedPdf.prototype.flushReliefText;
  let flushing = false, reads = 0;
  t.mock.method(fs, "createAnonymous", async (...args: Parameters<typeof create>) => {
    const file = await create(...args); handles.add(file.fh); return file;
  });
  t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {await release(...args); handles.delete(args[1]);});
  t.mock.method(RetainedPdf.prototype, "flushReliefText", async function (this: InstanceType<typeof RetainedPdf>) {
    flushing = true;
    try {await flush.call(this);} finally {flushing = false;}
  });
  t.mock.method(PagedStorage.prototype, "read", async function (this: InstanceType<typeof PagedStorage>, position: number, length: number) {
    if (flushing) {
      reads++;
      assert.ok(length <= 16384, "foreground replay reads bounded chunks");
      if (mode === "read-failure") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return read.call(this, position, length);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", saved);
    let stderr = "";
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (mode === "cancel") await assert.rejects(operation, error => error === failure);
    else assert.equal((await operation).exitCode, mode === "success" ? 0 : 1, stderr);
    assert.ok(reads > 0, "exercise the retained foreground queue");
    assert.equal(handles.size, 0, "close all anonymous backing handles");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const output = await readFuseFile(fs, "/input.pdf");
    if (mode === "success") assert.equal(PdfDocument.load(output).extractText().trim(), "tttttttt");
    else assert.deepEqual(output, saved, "failed replay preserves the existing destination");
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync"] as const)
for (const bidi of [false, true])
it(`ends relief at intervening ordinary text (${route}, bidi=${bidi})`, async () => {
  const source = Object.fromEntries(readZipArchiveEntries(document("Arial", "emboss-normal", false, bidi)));
  const xml = new TextDecoder().decode(source["word/document.xml"]);
  const first = xml.slice(xml.indexOf("<w:r>"), xml.indexOf("</w:r>") + "</w:r>".length);
  const input = createStoredZipArchive({...source, "word/document.xml": new TextEncoder().encode(xml.replace("</w:p>", `${first}</w:p>`))});
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]), args = ["--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const page = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0);
    assert.equal(page.extractText().trim(), "tttttttttttt");
    assert.deepEqual(page.evaluateDisplayList().glyphs.map(g => g.actualText === ""), [
      ...Array<boolean>(4).fill(true), ...Array<boolean>(8).fill(false), ...Array<boolean>(4).fill(true), ...Array<boolean>(4).fill(false)
    ]);
  } finally {await fs.destroy();}
});
