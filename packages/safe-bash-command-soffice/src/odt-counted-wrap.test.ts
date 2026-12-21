import assert from "node:assert/strict";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import boundaries from "./fixtures/odt-counted-wrap/boundaries.json" with {type: "json"};
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-counted-wrap/wasm.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(sample: typeof recorded.samples[number]) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${recorded.automatic[sample.automatic]}</office:automatic-styles><office:body>${sample.content}</office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}>${recorded.styles[sample.styles]}</office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file" = "command") {
  const original = input.slice(), files = new Map([["/input.odt", input], ["/input.pdf", encode("previous PDF")]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
function check(glyphs: Awaited<ReturnType<typeof convert>>, sample: typeof recorded.samples[number]) {
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], sample.lines.map(line => line.text));
  let index = 0;
  for (const line of sample.lines) for (const [column, char] of [...line.text].entries()) {
    const glyph = glyphs[index++]!;
    assert.equal(glyph.unicode, char);
    assert.equal(glyph.fontName.split("+").at(-1), line.font);
    assert.equal(glyph.fontSize, line.size);
    assert.deepEqual(Object.values(glyph.color).map(value => Math.round(value * 255)), [52, 102, 163]);
    assert.ok(Math.abs(glyph.matrix[4] - line.x[column]!) < 0.002, `${sample.name}: glyph ${index} x=${glyph.matrix[4]}, expected ${line.x[column]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - line.y) < 0.002);
  }
}

// Recorded actual Matbee 2.7.2 WASM exports; no live reference runtime.
// Assert complete line membership and every retained blank, origin and font.
for (const sample of recorded.samples) it(`wraps counted ODT spaces: ${sample.name}`, async () => {
  check(await convert(document(sample)), sample);
});
for (const route of ["sync", "async", "file"] as const) it(`keeps the final complete Courier portion through ${route}`, async () => {
  const sample = recorded.samples.find(sample => sample.name === "Courier-New-wrap-2.75-gap3-False")!;
  check(await convert(document(sample), route), sample);
});

for (const sample of boundaries) it(`retains ordinary and nonbreaking ODT boundaries: ${sample.name}`, async () => {
  const input = createStoredZipArchive({"content.xml": encode(sample.content), "styles.xml": encode(sample.styles)});
  const glyphs = await convert(input), lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), sample.lines.map(line => line.trimEnd()));
});

it("keeps counted blanks and equivalent styled words across single-byte storage chunks", async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const sample = recorded.samples.find(sample => sample.name === "Courier-New-wrap-2.75-gap3-False")!;
  const split = {...sample, content: sample.content.replaceAll('text:c="3"', 'text:c="1"').replaceAll('<text:s text:c="1"/>', '<text:span><text:s/></text:span><text:s text:c="2"/>').replace('Words', '<text:span>Wo</text:span>rds')};
  check(await convert(document(split)), sample);
  check(await convert(document(split), "sync"), sample);
});

for (const failure of ["input", "output", "cancel", "storage"] as const) it(`keeps counted-space conversion bounded and atomic on ${failure}`, async t => {
  const sample = recorded.samples.find(sample => sample.name === "Courier-New-wrap-2.75-gap3-False")!;
  const input = document(sample), previous = encode("previous PDF"), backing = createMemoryFuseFileSystem();
  const handles = new Set<unknown>(), controller = new AbortController(), reason = new Error("stop counted spaces");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (new TextDecoder().decode(bytes).includes("LiberationMono")) {
      injected = true;
      if (failure === "cancel") controller.abort(reason);
      if (failure === "storage") throw reason;
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(async () => operation, (error: unknown) => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.equal(injected, failure !== "input");
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await backing.destroy();}
});

for (const route of ["command", "sync"] as const) it(`does not round an internal Courier word boundary through ${route}`, async () => {
  const sample = recorded.samples.find(sample => sample.name === "Courier-New-wrap-2.75-gap3-False")!;
  const glyphs = await convert(document({...sample, content: sample.content.replace("Words", "Words Extra")}), route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), ["Test", "Middle", "End   Again", "More", "Words Extra"]);
});
