import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024});
  const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
  const scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: backing, ...io})
      : await createSofficeCommand().execute({fs: backing, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual(files.get("/input.rtf"), original);
    assert.equal(scratch.size, 0);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded @matbee/libreoffice-converter 2.7.2 WASM output; no native oracle.
const recorded = JSON.parse(await readFile(new URL("./fixtures/rtf-ruby-pdf.json", import.meta.url), "utf8")) as {
  cases: {name: string; inputSHA256: string; glyphs: {char: string; x: number; y: number; size: number; font: string}[]}[];
};
const references = recorded.cases;
const inputs = new Map(await Promise.all(references.map(async ({name}) => [name,
  new Uint8Array(await readFile(new URL(`./fixtures/rtf-docx-ruby/${name}.rtf`, import.meta.url)))
] as const)));
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references.filter(value => route === "command" || route === "sync" || value.name === "next-body-center")) {
  it(`renders RTF ruby EQ ${reference.name} (${route})`, async () => {
    const input = inputs.get(reference.name)!;
    assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
    const pdf = await convert(input, route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    const expected = reference.glyphs.filter(g => g.char.trim());
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.char).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const target = expected[index]!;
      assert.ok(glyph.fontName.endsWith(target.font), `${index} ${target.char} font: ${glyph.fontName} vs ${target.font}`);
      assert.equal(glyph.fontSize, target.size, `${index} ${target.char} size`);
      assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3, `${index} ${target.char} x: ${glyph.matrix[4]} vs ${target.x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - target.y) < 0.06, `${index} ${target.char} y: ${792 - glyph.baselineY} vs ${target.y}`);
    }
  });
}

for (const route of ["command", "sync"] as const)
it(`keeps paired RTF ruby independent across an annotation edit (${route})`, async () => {
  const tails = [];
  for (const name of ["pair", "pair-edited"]) {
    const glyphs = (await convert(inputs.get(name)!, route)).getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    assert.ok(text.includes(name === "pair" ? "hintBase" : "readBase"));
    assert.ok(text.includes("noteOther"));
    tails.push(glyphs.slice(text.indexOf("note")).map(g => ({text: g.unicode, x: g.matrix[4], y: g.baselineY, size: g.fontSize, font: g.fontName})));
  }
  assert.deepEqual(tails[0], tails[1]);
});

for (const failure of ["none", "storage", "cancel ruby", "cancel publication", "output limit"] as const)
it(`RTF ruby preserves bounded storage and atomic output: ${failure}`, async t => {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024}), controller = new AbortController();
  const input = inputs.get("minimal-empty")!, previous = encode("existing PDF");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0, retainedRuby = false;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); writes++;
    if (new TextDecoder().decode(bytes).includes("hintBase")) {
      retainedRuby = true;
      if (failure === "storage") throw new Error("ruby storage failed");
      if (failure === "cancel ruby") controller.abort();
    }
    return write.call(this, position, bytes);
  });
  const scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Parameters<NonNullable<typeof fs.publish>>[1], chunks: Parameters<NonNullable<typeof fs.publish>>[2], options: Parameters<NonNullable<typeof fs.publish>>[3]) {
      return fs.publish!(parent, name, (async function* () {
        for await (const bytes of chunks) {
          assert.ok(bytes.length <= 16384); published++;
          if (failure === "cancel publication") controller.abort();
          yield bytes;
        }
      })(), options);
    }
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {
      filesystem: backing, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "none") {
      assert.equal((await operation).exitCode, 0, stderr);
      assert.ok(reads > 0 && writes > 0 && published > 0 && retainedRuby);
      assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.some(g => g.unicode === "h" && g.fontSize === 6));
    } else {
      if (failure === "storage") {
        assert.equal((await operation).exitCode, 1);
        assert.ok(stderr.includes("ruby storage failed"));
      } else await assert.rejects(operation, failure.startsWith("cancel") ? {name: "AbortError"} : /Output byte limit exceeded/);
      if (failure === "cancel publication") assert.ok(published > 0);
      if (failure === "cancel ruby") assert.ok(retainedRuby);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", "input.pdf"].sort());
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const)
it(`scopes ruby to its field and leaves unrelated instructions hidden (${route})`, async () => {
  const source = new TextDecoder().decode(inputs.get("minimal-empty")!);
  const field = source.slice(source.indexOf("{\\field"), source.indexOf(" after"));
  const input = source.slice(0, -1) + String.raw` RESET {\*\unknown ${field}}{\field{\*\fldinst EQ \\f(1,2)}{\fldrslt CACHED}} {\field{\*\fldinst PAGE}{\fldrslt 99}}}`;
  const glyphs = (await convert(encode(input), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before hintBase afterRESET CACHED 1");
  assert.ok(glyphs.filter(g => g.fontSize === 6).map(g => g.unicode).join("") === "hint");
  assert.ok(glyphs.slice(-14).every(g => g.fontSize === 12));
});

for (const route of ["file", "sync"] as const)
it(`enforces the existing ruby paragraph working limit atomically (${route})`, async () => {
  const source = new TextDecoder().decode(inputs.get("minimal-empty")!);
  const input = encode(source.replace("Before ", "a".repeat(65537))), previous = encode("existing PDF");
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input], ["/input.pdf", previous]]);
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(["--convert-to", "pdf", "/input.rtf"], files)
      : await runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.ok(("stderr" in result ? result.stderr : stderr).includes("working limit"));
    assert.deepEqual(files.get("/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});
