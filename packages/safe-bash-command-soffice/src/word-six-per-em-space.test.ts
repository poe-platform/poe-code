import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/word-six-per-em-space/reference.json" with {type: "json"};

// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. DOCX inputs are its ODT exports.
// Source packet SHA256: a684e6fd034f194d361c1d6a1815cead69929037695f602d67ccda4728755a6b.
const inputs = await Promise.all(reference.map(async sample => {
  const bytes = new Uint8Array(await readFile(new URL(`./fixtures/word-six-per-em-space/${sample.name}`, import.meta.url)));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sample.sha256);
  return bytes;
}));

for (const route of ["command", "sync"] as const)
for (const [index, sample] of reference.entries())
it(`preserves recorded six-per-em space: ${sample.name} (${route})`, async () => {
  const page = (await convert(inputs[index]!, sample.name, route))!;
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "A\u2006B");
  for (const [i, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[i]!;
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(page.height - glyph.baselineY - expected.y) < 0.001);
    for (const [channel, value] of Object.entries({r: 0x34 / 255, g: 0x66 / 255, b: 0xa3 / 255}))
      assert.ok(Math.abs(glyph.color[channel as "r" | "g" | "b"] - value) < 0.00001);
  }
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - sample.glyphs[0]!.x) < 0.001);
  const blank = glyphs[1]!;
  assert.ok(Math.abs(blank.advanceWidth - sample.advance) < 0.001, `PDF blank width ${blank.advanceWidth}, expected ${sample.advance}`);
  const advance = glyphs[2]!.matrix[4] - blank.matrix[4];
  assert.ok(Math.abs(advance - sample.advance) < 0.001, `painted blank advance ${advance}, expected ${sample.advance}`);
});

for (const [family, font, ordinary, six] of [["Courier New", "LiberationMono", 0.6, 0.167], ["Arial", "LiberationSans", 0.277, 0.166], ["Times New Roman", "LiberationSerif", 0.25, 0.166]] as const)
it(`keeps six-per-em Unicode distinct beside ordinary, en and em spaces in ${family}`, async () => {
  const text = "A \u2006B\u2002C\u2003D\u2006E";
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="48"/><w:kern w:val="0"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:body></w:document>`)});
  const page = (await convert(input, "mixed.docx", "sync"))!;
  const {glyphs} = page.evaluateDisplayList();
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 1);
  const widths = new Map([[" ", ordinary], ["\u2006", six], ["\u2002", 0.5], ["\u2003", 1]]);
  for (const glyph of glyphs) {
    assert.equal(glyph.fontName.split("+").at(-1), font);
    assert.equal(glyph.fontSize, 24);
    const width = widths.get(glyph.unicode);
    if (width !== undefined) assert.ok(Math.abs(glyph.advanceWidth - width * 24) < 0.001);
  }
});

for (const failure of ["input limit", "output limit", "cancel", "storage"] as const)
it(`keeps six-per-em conversion bounded and atomic on ${failure}`, async t => {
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
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3), path = `/${name}`, output = `/${name.slice(0, name.lastIndexOf("."))}.pdf`;
  const files = new Map([[path, input], [output, previous]]);
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, path, input); await writeFuseFile(backing, output, previous);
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
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [path.slice(1), output.slice(1)].sort());
    if (failure) {assert.deepEqual(await readFuseFile(backing, output), previous); return;}
    const pdf = PdfDocument.load(route === "sync" ? files.get(output)! : await readFuseFile(backing, output));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page;
  } finally {await fs.destroy();}
}
