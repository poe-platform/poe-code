import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/word-quarter-em-space/metrics.json" with {type: "json"};

// Recorded actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live oracle.
const inputs = await Promise.all(reference.map(sample => readFile(new URL(`./fixtures/word-quarter-em-space/${sample.name}.odt`, import.meta.url)).then(bytes => new Uint8Array(bytes))));
for (const route of ["command", "sync"] as const)
for (const [index, sample] of reference.entries())
if (route === "command" || sample.glyphs.length === 3)
it(`preserves recorded quarter-em metrics: ${sample.name} (${route})`, async () => {
  const page = (await convert(inputs[index]!, "odt", route))!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g.text).join(""));
  for (const [i, glyph] of page.glyphs.entries()) {
    const expected = sample.glyphs[i]!;
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.equal(glyph.fontSize, expected.size);
    for (const [channel, value] of Object.entries({r: 0x34 / 255, g: 0x66 / 255, b: 0xa3 / 255})) assert.ok(Math.abs(glyph.color[channel as "r" | "g" | "b"] - value) < 0.00001);
    // The original direct ODT recording predates the accepted 0.1pt origin fix.
    // Compare relative advances independently of that absolute origin.
    assert.ok(Math.abs(glyph.matrix[4] - page.glyphs[0]!.matrix[4] - (expected.x - sample.glyphs[0]!.x)) < 0.001, `glyph ${i} x`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.y) < 0.001, `glyph ${i} y`);
    if (glyph.unicode === "\u2005") {
      assert.ok(Math.abs(glyph.advanceWidth - expected.size / 4) < 0.001);
      assert.ok(Math.abs(page.glyphs[i + 1]!.matrix[4] - glyph.matrix[4] - expected.size / 4) < 0.001);
    }
  }
});

const text = "A \u2005 \u2005B\u2002C\u2003D\u2009E\u202fF";
function document(family: string, size: number) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/><w:kern w:val="0"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`)});
}
// Simple-script DOCX controls (kerning disabled) extend the measured advance to 36pt and
// keep ordinary spaces distinct when the same blank glyph is reused.
for (const [family, font, normalWidth] of [["Courier New", "LiberationMono", 0.6], ["Arial", "LiberationSans", 0.277], ["Times New Roman", "LiberationSerif", 0.25]] as const)
for (const size of [12, 24, 36]) it(`keeps neighboring spaces distinct in ${family} ${size}pt DOCX`, async () => {
  const page = (await convert(document(family, size), "docx", "sync"))!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), text);
  assert.equal(new Set(page.glyphs.map(g => g.baselineY)).size, 1);
  const widths = new Map([[" ", normalWidth], ["\u2005", 0.25], ["\u2002", 0.5], ["\u2003", 1], ["\u2009", 0.2], ["\u202f", family === "Courier New" ? 0.3 : 0.2]]);
  for (const [index, glyph] of page.glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), font);
    assert.equal(glyph.fontSize, size);
    const width = widths.get(glyph.unicode);
    if (width !== undefined) assert.ok(Math.abs(glyph.advanceWidth - size * width) < 0.001, `${glyph.unicode} width ${glyph.advanceWidth}, expected ${size * width}`);
    if (glyph.unicode === "\u2005") assert.ok(Math.abs(page.glyphs[index + 1]!.matrix[4] - glyph.matrix[4] - size / 4) < 0.001);
  }
});
it("shares DOCX quarter-em output with the owning command", async () => {
  const input = document("Arial", 24);
  const page = (await convert(input, "docx", "command"))!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), text);
  for (const glyph of page.glyphs) {
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, 24);
    if (glyph.unicode === "\u2005") assert.ok(Math.abs(glyph.advanceWidth - 6) < 0.001);
  }
});

it("keeps 36pt quarter-em runs in their selected faces beside 12pt letters", async () => {
  const families = ["Courier New", "Arial", "Times New Roman"];
  const runs = families.map(family => ["A", "\u2005", "B"].map(character => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${character === "\u2005" ? 72 : 24}"/><w:kern w:val="0"/></w:rPr><w:t>${character}</w:t></w:r>`).join("")).join("");
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${runs}</w:p></w:body></w:document>`)});
  const page = (await convert(input, "docx", "command"))!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "A\u2005BA\u2005BA\u2005B");
  for (const [index, glyph] of page.glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), ["LiberationMono", "LiberationSans", "LiberationSerif"][Math.floor(index / 3)]);
    assert.equal(glyph.fontSize, glyph.unicode === "\u2005" ? 36 : 12);
    if (glyph.unicode === "\u2005") {
      assert.ok(Math.abs(glyph.advanceWidth - 9) < 0.001);
      assert.ok(Math.abs(page.glyphs[index + 1]!.matrix[4] - glyph.matrix[4] - 9) < 0.001);
    }
  }
});

for (const failure of ["input limit", "output limit", "cancel", "storage"] as const)
it(`preserves quarter-em source, output and storage bounds on ${failure}`, async t => {
  const controller = new AbortController(), write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  await convert(inputs[0]!, "odt", "command", failure, controller);
  assert.equal(injected, failure !== "input limit");
});

async function convert(input: Uint8Array, format: string, route: "command" | "sync", failure?: "input limit" | "output limit" | "cancel" | "storage", controller = new AbortController()) {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3), path = `/input.${format}`;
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
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(backing, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
