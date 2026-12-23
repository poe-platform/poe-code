import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/word-three-per-em-space/metrics.json" with {type: "json"};

// Recorded actual Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Original ODT and WASM-exported DOCX inputs; no live reference runtime.
// Source packet SHA256: a684e6fd034f194d361c1d6a1815cead69929037695f602d67ccda4728755a6b.
const inputs = await Promise.all(reference.map(sample => readFile(new URL(`./fixtures/word-three-per-em-space/${sample.name}`, import.meta.url)).then(bytes => new Uint8Array(bytes))));
for (const [index, sample] of reference.entries())
for (const route of ["command", "sync"] as const)
it(`preserves three-per-em spacing: ${sample.name} (${route})`, async () => {
  const input = inputs[index]!;
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = (await convert(input, sample.name, route))!;
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), {glyphs} = page.evaluateDisplayList();
  assert.deepEqual([0, 0, page.width, page.height], sample.page);
  assert.equal(glyphs.map(g => g.unicode).join(""), "A\u2004B");
  for (const [i, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[i]!;
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.equal(glyph.fontSize, expected.size);
    for (const [channel, value] of Object.entries({r: (expected.color >> 16) / 255, g: (expected.color >> 8 & 255) / 255, b: (expected.color & 255) / 255})) assert.ok(Math.abs(glyph.color[channel as "r" | "g" | "b"] - value) < 0.00001);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.y) < 0.001, `glyph ${i} baseline`);
  }
  // Isolate the blank from accepted differences in letter metrics and ODT origin.
  const advance = glyphs[2]!.matrix[4] - glyphs[1]!.matrix[4];
  const expectedAdvance = sample.glyphs[2]!.x - sample.glyphs[1]!.x;
  assert.ok(Math.abs(advance - expectedAdvance) < 0.001, `blank advance ${advance}, expected ${expectedAdvance}`);
});

it("keeps a reused Courier blank distinct from ordinary, en and em spaces", async () => {
  const text = "A \u2004B\u2002C\u2003D\u2004E";
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="48"/><w:kern w:val="0"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:body></w:document>`)});
  const pdf = (await convert(input, "mixed.docx", "sync"))!;
  const {glyphs} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  const widths = new Map([[" ", 14.4], ["\u2004", 7.992], ["\u2002", 12], ["\u2003", 24]]);
  for (const glyph of glyphs) {
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationMono");
    assert.equal(glyph.fontSize, 24);
    const width = widths.get(glyph.unicode);
    if (width !== undefined) assert.ok(Math.abs(glyph.advanceWidth - width) < 0.001, `U+${glyph.unicode.codePointAt(0)!.toString(16)} width ${glyph.advanceWidth}, expected ${width}`);
  }
});

for (const failure of ["input limit", "output limit", "cancel", "storage"] as const)
it(`keeps three-per-em conversion atomic and bounded on ${failure}`, async t => {
  const controller = new AbortController(), write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (new TextDecoder().decode(bytes).includes("LiberationMono")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  await convert(inputs[0]!, reference[0]!.name, "command", failure, controller);
  assert.equal(injected, failure !== "input limit");
});

async function convert(input: Uint8Array, name: string, route: "command" | "sync", failure?: "input limit" | "output limit" | "cancel" | "storage", controller = new AbortController()) {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3), path = `/input.${name.split(".").at(-1)}`;
  const files = new Map([[path, input], ["/input.pdf", previous]]);
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, path, input); await writeFuseFile(backing, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", path];
    let diagnostic = "";
    const execute = async () => route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure && failure !== "storage") await assert.rejects(execute, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    else {
      const result = await execute();
      assert.equal(result.exitCode, failure ? 1 : 0, "stderr" in result ? result.stderr : diagnostic);
      if (failure === "storage") assert.ok(diagnostic.includes("font storage failed"));
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get(path), original);
    assert.deepEqual(await readFuseFile(backing, path), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [path.slice(1), "input.pdf"].sort());
    if (failure) {assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous); return;}
    return PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(backing, "/input.pdf"));
  } finally {await fs.destroy();}
}
