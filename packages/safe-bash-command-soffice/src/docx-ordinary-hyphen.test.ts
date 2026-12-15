import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import repeated from "./fixtures/docx-soft-hyphen/repeated.json" with {type: "json"};
import reference from "./fixtures/docx-soft-hyphen/ordinary.json" with {type: "json"};


// Recorded @matbee/libreoffice-converter 2.7.2 WASM; no live reference runtime.
const source = await readFile(new URL("./fixtures/docx-soft-hyphen/body.docx", import.meta.url));
function fixture(sample: {xml: string}) {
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
for (const sample of reference)
if (route === "sync" || route === "async" || sample.id === "body-discretionary-hyphen-08" || sample.id === "body-discretionary-hyphen-05-u2010" || sample.id === "body-discretionary-hyphen-05-u2011")
it(`fits visible body hyphens: ${sample.id} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  // Writer extracts its nonbreaking glyph as ASCII; retain our source codepoint.
  const expected = sample.lines.map(line => sample.mode === "u2011" ? line.replaceAll("-", "\u2011") : line);
  assert.deepEqual([...lines.values()].map(line => line.trim()), expected);
});

for (const failure of ["limit", "cancel", "storage"] as const)
it(`preserves ordinary hyphen source and output on ${failure}`, async t => {
  const sample = repeated[3]!;
  const input = fixture(sample), fs = createMemoryFuseFileSystem();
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

for (const sample of reference.filter(sample => ["body-discretionary-hyphen-08", "body-discretionary-hyphen-05-u2010", "body-discretionary-hyphen-05-u2011"].includes(sample.id)))
it(`preserves editable hyphen text: ${sample.id}`, async () => {
  const input = fixture(sample), files = new Map([["/input.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "txt", "/input.docx"], files)).exitCode, 0);
  const hyphen = sample.mode === "hard" ? "-" : sample.mode === "u2010" ? "\u2010" : "\u2011";
  assert.equal(new TextDecoder().decode(files.get("/input.txt")).trim(), `Keep Alpha${hyphen}Beta`);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of repeated)
if (route === "sync" || route === "async" || sample.layout === "narrow" && sample.count > 1)
it(`keeps consecutive body hyphens together: ${sample.id} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trim()), sample.lines);
});

for (const route of ["sync", "async"] as const)
for (const symbols of ["--", "‐‐", "-‐", "‐-"])
it(`keeps mixed and separately styled hyphens together: ${symbols} (${route})`, async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const sample = repeated[3]!;
  const xml = sample.xml.replace("Keep Alpha--Beta", `Keep Alpha${symbols[0]}</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:color w:val="FF0000"/></w:rPr><w:t>${symbols[1]}Beta`);
  const input = fixture({xml}), glyphs = await convert(input, route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trim()), ["Keep", `Alpha${symbols}Beta`]);
  for (const glyph of glyphs.slice(-5)) assert.deepEqual(glyph.color, {r: 1, g: 0, b: 0});
  const files = new Map([["/input.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "txt", "/input.docx"], files)).exitCode, 0);
  assert.equal(new TextDecoder().decode(files.get("/input.txt")).trim(), `Keep Alpha${symbols}Beta`);
  assert.deepEqual(files.get("/input.docx"), input);
});
