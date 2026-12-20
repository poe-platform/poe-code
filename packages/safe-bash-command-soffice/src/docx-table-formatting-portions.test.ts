import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {runSofficeFileCli} from "./index.js";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-table-formatting-portions.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference runtime.
// Visible glyph origins are [character, x, y-from-top]. Ordinary mixed controls
// restore the recorded 12pt prefix/suffix around the single-run 8pt control.
const source = await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url));
function fixture(xml: string) {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(xml: string, route: "command" | "sync") {
  const input = fixture(xml), original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [612, 792]);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(display.paths, []);
    return display.glyphs;
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync"] as const)
for (const sample of reference)
it(`completes table formatting portions: ${sample.name} (${route})`, async () => {
  const all = await convert(sample.xml, route), glyphs = all.filter(glyph => glyph.unicode.trim());
  const single = sample.name.startsWith("ordinary") && !sample.name.endsWith("mixed");
  assert.equal(all.map(glyph => glyph.unicode).join(""), (single ? "HH HH" : "Before HH HH After") + "Second body paragraph.");
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, expected] of sample.glyphs.entries()) {
    const glyph = glyphs[index]!;
    assert.equal(glyph.unicode, expected[0]);
    assert.ok(Math.abs(glyph.matrix[4] - Number(expected[1])) < 0.0001,
      `glyph ${index} x=${glyph.matrix[4]}, expected ${expected[1]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - Number(expected[2])) < 0.0001);
    assert.equal(glyph.fontSize, sample.name !== "uniform-merged" && (single ? index < 4 : index >= 6 && index < 10) ? 8 : 12);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
});

it("completes formatting portions across one-byte storage chunks", async t => {
  const xml = reference[0]!.xml, whole = await convert(xml, "command");
  const table = RetainedOfficeBlocks.prototype.table;
  let chunks = 0;
  t.mock.method(RetainedOfficeBlocks.prototype, "table", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof table>) {
    const retained = await table.call(this, ...args);
    if (!retained?.paragraphs) return retained;
    const paragraphs = retained.paragraphs.bind(retained);
    return {...retained, async *paragraphs(...args: Parameters<typeof paragraphs>) {
      for await (const paragraph of paragraphs(...args)) yield {...paragraph, text: (async function*() {
        for await (const bytes of paragraph.text) for (const byte of bytes) {chunks++; yield Uint8Array.of(byte);}
      })()};
    }};
  });
  const split = await convert(xml, "command");
  assert.ok(chunks >= 17);
  assert.equal(split.length, whole.length);
  for (const [index, glyph] of split.entries()) {
    assert.equal(glyph.unicode, whole[index]!.unicode);
    assert.ok(Math.abs(glyph.matrix[4] - whole[index]!.matrix[4]) < 0.0001);
    assert.equal(glyph.baselineY, whole[index]!.baselineY);
  }
});

for (const failure of ["none", "input limit", "output limit", "cancel", "storage"] as const)
it(`bounds mixed-size table storage and preserves atomic output on ${failure}`, async t => {
  const input = fixture(reference[0]!.xml), backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0, injected = false;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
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
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 1000} : failure === "input limit" ? {maxInputBytes: 1} : {}
    });
    if (failure === "storage" || failure === "none") assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.equal(injected, failure !== "input limit");
    assert.equal(scratch.size, 0, "temporary handles released");
    assert.ok(largestRead <= 16384);
    assert.ok(largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
