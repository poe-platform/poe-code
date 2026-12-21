import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import boundaries from "./fixtures/word-wj-overflow/boundaries.json" with {type: "json"};
import recorded from "./fixtures/word-wj-overflow/wasm.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, format: string, route: "command" | "sync" | "async" | "file" = "command") {
  const original = Uint8Array.from(input), files = new Map([[`/input.${format}`, input], ["/input.pdf", encode("previous PDF")]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", "pdf", `/input.${format}`];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, `/input.${format}`, input); await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(Uint8Array.from(files.get(`/input.${format}`)!), original);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), original);
    assert.deepEqual([...files.keys()], [`/input.${format}`, "/input.pdf"]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.pdf"].sort());
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Exact ODT and WASM-produced DOCX inputs, with recorded Matbee 2.7.2 results.
// Both renderers must distinguish a cut in the blank from a fitting joined blank.
for (const route of ["command", "sync"] as const)
for (const sample of recorded) it(`cuts only overflowing WJ blanks: ${sample.file} (${route})`, async () => {
  const input = await readFile(new URL(`./fixtures/word-wj-overflow/${sample.file}`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const glyphs = await convert(input, sample.file.split(".").at(-1)!, route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), sample.lines);
  assert.ok(glyphs.every(glyph => glyph.unicode !== "\u2060"));
  const visible = glyphs.filter(glyph => glyph.unicode !== " ");
  assert.equal(visible.length, sample.glyphs.length);
  for (const [index, glyph] of visible.entries()) {
    const [char, font, size, color, origin] = sample.glyphs[index]!;
    assert.equal(glyph.unicode, char);
    assert.equal(glyph.fontName.split("+").at(-1), font);
    assert.equal(glyph.fontSize, size);
    assert.equal(Math.round(glyph.color.r * 255) * 65536 + Math.round(glyph.color.g * 255) * 256 + Math.round(glyph.color.b * 255), color);
    assert.ok(Math.abs(glyph.matrix[4] - (origin as number[])[0]!) < 0.06);
  }
});

for (const route of ["command", "sync"] as const)
for (const sample of boundaries) it(`keeps neighboring WJ and plain-space cuts: ${sample.name} (${route})`, async () => {
  const input = createStoredZipArchive({"content.xml": encode(sample.content), "styles.xml": encode(sample.styles)});
  const glyphs = await convert(input, "odt", route), lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), sample.lines);
});

for (const route of ["async", "file"] as const)
for (const width of ["65.3", "65.4"]) it(`keeps WJ blank fitting through ${route} at ${width}pt`, async () => {
  const sample = recorded.find(sample => sample.file === `nonbreaking-edge-Arial-docx-${width}.docx`)!;
  const input = await readFile(new URL(`./fixtures/word-wj-overflow/${sample.file}`, import.meta.url));
  const glyphs = await convert(input, "docx", route), lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), sample.lines);
});

for (const width of ["65.3", "65.4"]) it(`keeps WJ blank cuts across style and single-byte chunks at ${width}pt`, async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const sample = recorded.find(sample => sample.file === `nonbreaking-edge-Arial-odt-${width}.odt`)!;
  const entries = readZipArchiveEntries(await readFile(new URL(`./fixtures/word-wj-overflow/${sample.file}`, import.meta.url)));
  entries.set("content.xml", encode(new TextDecoder().decode(entries.get("content.xml")).replaceAll("Alpha\u2060 Beta", "<text:span>Alpha</text:span><text:span>\u2060</text:span><text:span> </text:span>Beta")));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  for (const route of ["command", "sync"] as const) {
    const glyphs = await convert(input, "odt", route), lines = new Map<number, string>();
    for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
    assert.deepEqual([...lines.values()].map(line => line.trimEnd()), sample.lines);
  }
});
for (const failure of ["input", "output", "cancel", "storage"] as const) it(`keeps overflowing WJ conversion bounded and atomic on ${failure}`, async t => {
  const input = Uint8Array.from(await readFile(new URL("./fixtures/word-wj-overflow/nonbreaking-edge-Courier-New-odt-79.2.odt", import.meta.url))), previous = encode("previous PDF"), backing = createMemoryFuseFileSystem();
  const handles = new Set<unknown>(), controller = new AbortController(), reason = new Error("stop WJ wrapping");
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


// Preserve the existing forced character cuts when a joined group is wider
// than the whole column; these are regression controls, not new oracle claims.
for (const route of ["command", "sync"] as const)
for (const [width, text, expected, indent] of [
  [20, "Keep Alpha\u2060 Beta", ["Ke", "ep", "Alp", "ha", "Bet", "a"], 0],
  [40, "Alpha\u2060 Beta\u2060 Gamma", ["Alpha", "Beta G", "amma"], 0],
  [50, "Alpha\u2060 Beta\u2060 Gamma", ["Alpha B", "eta Gam", "ma"], 5],
  [60, "Alpha\u2060 Beta\u2060 Gamma", ["Alpha Bet", "a Gamma"], 5]
] as const) it(`preserves forced cuts in overlong WJ groups at ${width}pt (${route})`, async () => {
  const sample = boundaries.find(sample => sample.name === "nonbreaking-boundaries-Arial-wj-space-60")!;
  const content = sample.content.replaceAll("Keep Alpha\u2060 Beta", text).replace('444pt', `${504 - width}pt`)
    .replaceAll('fo:text-indent="0pt"', `fo:text-indent="${indent}pt"`);
  const input = createStoredZipArchive({"content.xml": encode(content), "styles.xml": encode(sample.styles)});
  const glyphs = await convert(input, "odt", route), lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), [...expected, "Reset", ...expected]);
});
