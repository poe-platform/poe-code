import assert from "node:assert/strict";
import { it } from "node:test";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/word-terminal-blank/wasm.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
type Sample = typeof recorded.samples[number];
function document(sample: Sample) {
  return createStoredZipArchive(Object.fromEntries(Object.entries(sample.entries).map(([name, index]) => [name, encode(recorded.parts[index as number]!)])));
}
async function convert(input: Uint8Array, format: string, route: "sync" | "async" | "file" | "command") {
  const original = input.slice(), path = `/input.${format}`, args = ["--headless", "--convert-to", "pdf", path];
  const files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, path, input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get(path), original);
    assert.deepEqual(await readFuseFile(fs, path), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
function check(display: Awaited<ReturnType<typeof convert>>, sample: Sample, route: "sync" | "async" | "file" | "command") {
  const lines = new Map<number, string>();
  for (const glyph of display.glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  // The recorded next-line underline portion can emit dummy blanks; terminal
  // blanks on lines with visible text remain significant in this comparison.
  assert.deepEqual([...lines.values()].filter(line => line.trim()).map(line => line.trimStart()), sample.lines.map(line => line.text.trimStart()));
  const visible = display.glyphs.filter(glyph => glyph.unicode !== " ");
  let index = 0;
  for (const [lineIndex, line] of sample.lines.entries()) for (const [column, character] of [...line.text.replaceAll(" ", "")].entries()) {
    const glyph = visible[index++]!;
    assert.equal(glyph.unicode, character);
    assert.equal(glyph.fontName.split("+").at(-1), line.font);
    assert.equal(glyph.fontSize, line.size);
    assert.deepEqual(Object.values(glyph.color).map(value => Math.round(value * 255)), [line.color >> 16, line.color >> 8 & 255, line.color & 255]);
    assert.ok(Math.abs(glyph.matrix[4] - line.x[column]!) < 0.002);
    // FEFF underline font metrics on subsequent lines are separately owned.
    if (lineIndex === 0 || sample.effect !== "underline" || sample.kind !== "feff")
      assert.ok(Math.abs(792 - glyph.baselineY - line.y) < 0.002);
  }
  assert.equal(index, visible.length);
  if (sample.effect === "background" && sample.format === "odt" && route === "sync") {
    // This route does not import ODT character backgrounds. Keep that independent
    // limitation explicit while checking its affected text and underline paths.
    assert.equal(display.paths.length, 0);
  } else if (sample.effect !== "none") {
    // Only preceding-line paint is owned here. FEFF metrics and next-line
    // underline origins have independent recorded differences.
    const baseline = display.glyphs[0]!.baselineY;
    const bounds = display.paths.flatMap(path => {
      const points = path.segments.flatMap(s => s.kind === "rect" ? [[s.x, s.y], [s.x + s.width, s.y + s.height]] : s.kind === "move" || s.kind === "line" ? [[s.x, s.y]] : []);
      const top = Math.max(...points.map(p => p[1]!)), bottom = Math.min(...points.map(p => p[1]!));
      return bottom <= baseline + 12 && top >= baseline - 4 ? [Math.max(...points.map(p => p[0]!))] : [];
    });
    assert.ok(Math.abs(Math.max(...bounds) - sample.drawings[0]!.rect[2]!) < (route === "sync" && sample.format === "odt" ? 0.11 : 0.002), `terminal decoration: ${Math.max(...bounds)} expected ${sample.drawings[0]!.rect[2]}`);
  }
}

// Compact actual WASM recordings; neither a live nor a native oracle runs here.
for (const route of ["command", "sync"] as const)
for (const sample of recorded.samples)
it(`omits only the wrapped blank before no-break controls: ${sample.name} (${route})`, async () => {
  check(await convert(document(sample), sample.format, route), sample, route);
});

for (const route of ["async", "file"] as const)
for (const format of ["odt", "docx"])
for (const kind of ["plain", "wj", "feff"])
it(`keeps wrapper routes consistent for ${format} ${kind} (${route})`, async () => {
  const sample = recorded.samples.find(sample => sample.name === `whitespace-decorations-Arial-${kind}-background-${format}`)!;
  check(await convert(document(sample), format, route), sample, route);
});

for (const route of ["command", "sync"] as const)
for (const format of ["odt", "docx"])
for (const [kind, control] of [["wj", "\u2060"], ["feff", "\ufeff"]])
it(`keeps ${format} ${kind} after a split blank across UTF-8 chunks (${route})`, async t => {
  const sample = recorded.samples.find(sample => sample.name === `whitespace-controls-Arial-${kind}-66-${format}`)!;
  const entries = readZipArchiveEntries(document(sample)), part = format === "odt" ? "content.xml" : "word/document.xml";
  const value = new TextDecoder().decode(entries.get(part));
  assert.ok(value.includes("Keep Alpha ") && value.includes(control!));
  const split = format === "odt"
    ? value.replaceAll(`Keep Alpha ${control}Beta`, `Keep Alpha<text:span> </text:span><text:span>${control}</text:span><text:span>Beta</text:span>`)
    : value.replaceAll("Keep Alpha ", 'Keep Alpha</w:t></w:r><w:r><w:t xml:space="preserve"> ')
      .replaceAll(` ${control}Beta`, ` </w:t></w:r><w:r><w:t>${control}</w:t></w:r><w:r><w:t>Beta`);
  entries.set(part, encode(split));
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  check(await convert(createStoredZipArchive(Object.fromEntries(entries)), format, route), sample, route);
});

for (const [kind, control] of [["wj", "\u2060"], ["feff", "\ufeff"]])
for (const format of ["odt", "docx"])
for (const output of ["txt", "odt"])
if (format !== output) it(`preserves the editable ${format} blank before ${kind} in ${output}`, async () => {
  const sample = recorded.samples.find(sample => sample.name === `whitespace-controls-Arial-${kind}-66-${format}`)!;
  const input = document(sample), files = new Map([[`/input.${format}`, input]]);
  const result = await runSofficeCli(["--convert-to", output, `input.${format}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  function text(node: XmlElement): string {
    if (node.localName === "s") return " ";
    return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  }
  const value = new TextDecoder().decode(output === "txt" ? files.get("/input.txt") : readZipArchiveEntries(files.get("/input.odt")!).get("content.xml"));
  assert.ok((output === "txt" ? value : text(parseXml(value, {retainContent: true}))).includes(`Keep Alpha ${control}Beta`));
  assert.deepEqual(files.get(`/input.${format}`), input);
});

for (const failure of ["none", "input", "output", "cancel", "storage"] as const)
it(`keeps terminal-blank lookahead bounded and output atomic on ${failure}`, async t => {
  const sample = recorded.samples.find(sample => sample.name === "whitespace-decorations-Arial-feff-background-docx")!;
  const input = document(sample), previous = encode("previous PDF"), backing = createMemoryFuseFileSystem();
  const handles = new Set<unknown>(), controller = new AbortController(), reason = new Error("stop terminal blank lookahead");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  let inspected = false;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) {
      if (args[2]?.start === 11 && args[2].length === 3) {
        inspected = true;
        if (failure === "cancel") controller.abort(reason);
        if (failure === "storage") throw reason;
      }
      yield bytes;
    }
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}},
      limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1000} : {}
    });
    if (failure === "none" || failure === "storage") assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    else await assert.rejects(operation, (error: unknown) => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.equal(inspected, failure !== "input");
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
