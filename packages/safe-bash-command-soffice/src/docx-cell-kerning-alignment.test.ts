import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-cell-kerning-alignment/expected.json" with {type: "json"};

for (const route of ["command", "sync"] as const) for (const sample of reference)
it(`aligns ordinary kerning-enabled table text: ${sample.file} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-cell-kerning-alignment/${sample.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.deepEqual(display.paths, []);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "LEFTRIGHT");
    assert.equal(display.glyphs.length, sample.glyphs.length);
    for (const [index, expected] of sample.glyphs.entries()) {
      const glyph = display.glyphs[index]!;
      assert.equal(glyph.unicode, expected.text);
      assert.equal(glyph.fontName.split("+").at(-1), sample.file.startsWith("Arial") ? "LiberationSans-Bold" : "Carlito-Bold");
      assert.equal(glyph.fontSize, 11);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.0001, `glyph ${index}: x=${glyph.matrix[4]}, expected ${expected.x}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - expected.y) < 0.0001);
    }
  } finally {await fs.destroy();}
});

for (const failure of ["none", "input limit", "output limit", "cancel", "storage"] as const)
it(`keeps kerning-enabled table IO bounded and output atomic on ${failure}`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-cell-kerning-alignment/Arial-right-on.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw new Error("table storage failed");
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel") controller.abort();
        yield bytes;
      }
    })(), options);
    let stderr = "";
    const operation = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {}})
      .execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "none") {
      assert.equal((await operation).exitCode, 0, stderr);
      assert.ok(reads && writes && published);
    } else {
      if (failure === "storage") {
        assert.equal((await operation).exitCode, 1);
        assert.ok(stderr.includes("table storage failed"));
      } else await assert.rejects(async () => operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
      if (failure === "cancel") assert.ok(published);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
