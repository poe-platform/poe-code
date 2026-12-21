import assert from "node:assert/strict";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import recorded from "./fixtures/odt-leading-word-fit/wasm.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function document(sample: typeof recorded.samples[number]) {
  return createStoredZipArchive({
    "content.xml": encode(recorded.content[sample.content]!),
    "styles.xml": encode(recorded.styles[sample.styles]!)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), previous = encode("previous PDF");
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
      output = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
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
    assert.ok(Math.abs(792 - glyph.baselineY - line.y) < 0.002, `${sample.name}: glyph ${index} baseline`);
  }
}

// Actual recorded Matbee WASM exports, including the authored blank-only line.
for (const route of ["command", "sync"] as const)
for (const sample of recorded.samples) it(`fits the first ODT word after leading blanks through ${route}: ${sample.name}`, async () => {
  check(await convert(document(sample), route), sample);
});

// Adjacent controls derive line membership from the recorded font geometry;
// they are local boundary checks, not additional oracle observations.
for (const [family, width, step] of [["Arial", 32, 3.324], ["Times-New-Roman", 32, 3], ["Courier-New", 40, 7.2]] as const)
for (const count of [1, 2, 3, 4])
for (const delta of [-0.1, 0, 0.1])
for (const route of ["command", "sync"] as const)
it(`keeps adjacent leading-gap geometry through ${route}: ${family}, ${count} blanks, ${width + delta}pt`, async () => {
  const sample = recorded.samples.find(sample => sample.name === `${family}-${width}-leading-counted`)!;
  const plain = recorded.samples.find(sample => sample.name === `${family}-${width}-leading-plain`)!;
  const content = recorded.content[sample.content]!.replaceAll(`fo:margin-right="${504 - width}pt"`, `fo:margin-right="${504 - width - delta}pt"`)
    .replaceAll('<text:s text:c="2"/>', `<text:span><text:s/></text:span>${count > 1 ? `<text:s text:c="${count - 1}"/>` : ""}`);
  const input = createStoredZipArchive({"content.xml": encode(content), "styles.xml": encode(recorded.styles[sample.styles]!)});
  const glyphs = await convert(input, route), lines = new Map<number, (typeof glyphs)[number][]>();
  for (const glyph of glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  const overflow = family === "Courier-New" || family === "Arial" ? count >= 2 : count >= 3;
  const paragraph = overflow ? [" ".repeat(count), "Keep", "Alpha", "Beta"] : [" ".repeat(count) + "Keep", "Alpha", "Beta"];
  assert.deepEqual([...lines.values()].map(line => {
    const text = line.map(glyph => glyph.unicode).join("");
    return text.trim() ? text.trimEnd() : text;
  }), [...paragraph, "Reset", ...paragraph]);
  const advance = plain.lines[1]!.y - plain.lines[0]!.y;
  for (const [index, line] of [...lines.values()].entries()) {
    assert.ok(Math.abs(792 - line[0]!.baselineY - (plain.lines[0]!.y + index * advance)) < 0.002);
    assert.ok(line.every(glyph => glyph.fontSize === 12 && glyph.fontName.split("+").at(-1) === plain.lines[0]!.font));
    const text = line.map(glyph => glyph.unicode).join("");
    if (text.startsWith(" ")) {
      for (let i = 0; i < count; i++) assert.ok(Math.abs(line[i]!.matrix[4] - (54.1 + i * step)) < 0.002);
      if (!overflow) assert.ok(Math.abs(line[count]!.matrix[4] - (54.1 + count * step)) < 0.002);
    }
  }
});

for (const failure of ["input", "output", "cancel", "storage"] as const) it(`keeps leading-gap conversion bounded and atomic on ${failure}`, async t => {
  const sample = recorded.samples.find(sample => sample.name === "Courier-New-40-leading-counted")!;
  const input = document(sample), previous = encode("previous PDF"), backing = createMemoryFuseFileSystem();
  const handles = new Set<unknown>(), controller = new AbortController(), reason = new Error("stop leading-gap layout");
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

it("keeps leading blank source styles across single-byte retained chunks and sync wrapping", async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const sample = recorded.samples.find(sample => sample.name === "Courier-New-40-leading-counted")!;
  const content = recorded.content[sample.content]!.replace('</office:automatic-styles>', '<style:style style:name="Blank" style:family="text"><style:text-properties fo:color="#CC0000"/></style:style><style:style style:name="Word" style:family="text"><style:text-properties fo:color="#0000CC"/></style:style></office:automatic-styles>')
    .replaceAll('<text:s text:c="2"/>Keep', '<text:span text:style-name="Blank"><text:s/><text:span><text:s/></text:span></text:span><text:span text:style-name="Word">Ke<text:span>ep</text:span></text:span>');
  const input = createStoredZipArchive({"content.xml": encode(content), "styles.xml": encode(recorded.styles[sample.styles]!)});
  for (const route of ["command", "sync"] as const) {
    const glyphs = await convert(input, route);
    const blanks = glyphs.filter(glyph => glyph.color.r === 0.8);
    assert.equal(blanks.map(glyph => glyph.unicode).join(""), "    ");
    assert.ok(blanks.every(glyph => glyph.fontName.endsWith("LiberationMono") && glyph.fontSize === 12));
    assert.deepEqual([...new Set(blanks.map(glyph => Math.round((792 - glyph.baselineY) * 1000) / 1000))], [64, 132]);
    const words = glyphs.filter(glyph => glyph.color.b === 0.8);
    assert.equal(words.map(glyph => glyph.unicode).join(""), "KeepKeep");
    assert.ok(Math.abs(792 - words[0]!.baselineY - 77.6) < 0.002);
    assert.equal(words[0]!.matrix[4], 54.1);
  }
});

it("keeps synchronous output atomic when serialization fails after leading-gap layout", t => {
  const sample = recorded.samples.find(sample => sample.name === "Arial-32-leading-counted")!;
  const input = document(sample), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  let painted = false;
  t.mock.method(PdfDocument.prototype, "save", function(this: PdfDocument) {
    check(this.getPage(0).evaluateDisplayList().glyphs, sample);
    painted = true;
    throw new Error("serialization failed");
  });
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(painted, true);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("serialization failed"));
  assert.equal(result.stdout, "");
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});
