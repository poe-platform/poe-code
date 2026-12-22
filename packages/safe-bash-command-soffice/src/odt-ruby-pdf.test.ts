import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024});
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  const scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: backing, ...io})
      : await createSofficeCommand().execute({fs: backing, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.equal(scratch.size, 0);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded @matbee/libreoffice-converter 2.7.2 WASM output; no native oracle.
const recorded = JSON.parse(await readFile(new URL("./fixtures/odt-ruby-pdf/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; inputSHA256: string; glyphs: {char: string; x: number; y: number; size: number}[];
}[]};
const references = recorded.cases;
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references.filter(value => route === "command" || route === "sync" || value.name === "next-body-center")) {
  it(`lays out ruby body ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-ruby-pdf/${reference.name}.odt`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
    const pdf = await convert(input, route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    const expected = reference.glyphs.filter(g => g.char.trim());
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.char).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const target = expected[index]!;
      assert.equal(glyph.fontSize, target.size, `${index} ${target.char} size`);
      assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3, `${index} ${target.char} x: ${glyph.matrix[4]} vs ${target.x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - target.y) < 0.06, `${index} ${target.char} y: ${792 - glyph.baselineY} vs ${target.y}`);
    }
  });
}


const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const ruby = (annotation: string, base: string) => `<text:ruby text:style-name="Ruby"><text:ruby-base><text:span text:style-name="Base">${base}</text:span></text:ruby-base><text:ruby-text text:style-name="Annotation">${annotation}</text:ruby-text></text:ruby>`;
function document(body: string, alignment = "center") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Ruby" style:family="ruby" style:parent-style-name="RubyParent"/></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Body" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style><style:style style:name="RubyParent" style:family="ruby"><style:ruby-properties style:ruby-align="${alignment}" style:ruby-position="above"/></style:style><style:style style:name="Base" style:family="text"><style:text-properties fo:font-family="Times New Roman" fo:font-size="18pt"/></style:style><style:style style:name="Annotation" style:family="text" style:parent-style-name="AnnotationParent"/><style:style style:name="AnnotationParent" style:family="text"><style:text-properties fo:font-family="Courier New" fo:font-size="8pt" fo:font-weight="bold" fo:color="#123456"/></style:style></office:styles></office:document-styles>`)
  });
}
for (const route of ["command", "sync"] as const)
for (const alignment of ["left", "center", "right", "distribute-space", "distribute-letter"])
for (const wideAnnotation of [false, true])
it(`aligns the shorter ODT ruby row and scopes named annotation styles (${alignment}, ${wideAnnotation}, ${route})`, async () => {
  const annotation = wideAnnotation ? "ANNOTATION" : "AN", base = wideAnnotation ? "Z" : "Zebra";
  const glyphs = (await convert(document(`X ${ruby(annotation, base)} Y`, alignment), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), `X ${annotation}${base} Y`);
  const upper = glyphs.slice(2, 2 + annotation.length), lower = glyphs.slice(2 + annotation.length, 2 + annotation.length + base.length);
  assert.ok(upper.every(g => g.fontSize === 8 && g.fontName.includes("Mono") && g.fontName.includes("Bold")));
  assert.ok(lower.every(g => g.fontSize === 18 && g.fontName.includes("Serif")));
  assert.deepEqual(Object.values(upper[0]!.color!).map(value => Math.round(value * 255)), [18, 52, 86]);
  assert.ok(upper[0]!.baselineY > lower[0]!.baselineY);
  for (const neighbor of [glyphs[0]!, glyphs.at(-1)!]) {
    assert.equal(neighbor.baselineY, lower[0]!.baselineY);
    assert.equal(neighbor.fontSize, 12);
    assert.ok(!neighbor.fontName.includes("Bold"));
    assert.deepEqual(Object.values(neighbor.color!), [0, 0, 0]);
  }
  const left = (row: typeof glyphs) => row[0]!.matrix[4];
  const right = (row: typeof glyphs) => row.at(-1)!.matrix[4] + row.at(-1)!.advanceWidth;
  if (alignment === "left") assert.ok(Math.abs(left(upper) - left(lower)) < 0.06);
  if (alignment === "right") assert.ok(Math.abs(right(upper) - right(lower)) < 0.06);
  if (alignment === "distribute-letter" && !wideAnnotation) {
    assert.ok(Math.abs(left(upper) - left(lower)) < 0.06);
    assert.ok(Math.abs(right(upper) - right(lower)) < 0.06);
  }
  if (alignment === "center" || alignment === "distribute-space") assert.ok(Math.abs(left(upper) + right(upper) - left(lower) - right(lower)) < 0.06);
  assert.ok(glyphs.at(-1)!.matrix[4] >= Math.max(right(upper), right(lower)));
});
it("keeps each ruby pair independent when only the first annotation changes", async () => {
  const outputs = [];
  for (const first of ["hint", "read"]) {
    const glyphs = (await convert(document(`X ${ruby(first, "Base")} between ${ruby("note", "Other")} Y`), "sync")).getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    assert.equal(text, `X ${first}Base between noteOther Y`);
    outputs.push(glyphs.slice(text.indexOf("note")).map(g => ({text: g.unicode, x: g.matrix[4], y: g.baselineY, size: g.fontSize, font: g.fontName, color: g.color})));
  }
  assert.deepEqual(outputs[0], outputs[1]);
});
for (const failure of ["none", "storage", "cancel ruby", "cancel publication", "output limit"] as const)
it(`ruby retains bounded storage and atomic output: ${failure}`, async t => {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024}), controller = new AbortController();
  const input = document(`Before ${ruby("hint", "Base")} after`), previous = encode("existing PDF");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    writes++;
    if (new TextDecoder().decode(bytes).includes('"ruby":')) {
      if (failure === "storage") throw new Error("ruby storage failed");
      if (failure === "cancel ruby") controller.abort();
    }
    return write.call(this, position, bytes);
  });
  const publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel publication") controller.abort();
        yield bytes;
      }
    })(), options);
    let stderr = "";
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "none") {
      assert.equal((await operation).exitCode, 0, stderr);
      assert.ok(reads > 0 && writes > 0 && published > 0);
      assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.some(g => g.unicode === "h" && g.fontSize === 8));
    } else {
      if (failure === "storage") {
        assert.equal((await operation).exitCode, 1);
        assert.ok(stderr.includes("ruby storage failed"));
      } else await assert.rejects(operation, failure.startsWith("cancel") ? {name: "AbortError"} : /Output byte limit exceeded/);
      if (failure === "cancel publication") assert.ok(published > 0);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["file", "sync"] as const)
for (const failure of ["nested", "alignment", "working limit"] as const)
it(`rejects unsupported ODT ruby atomically (${failure}, ${route})`, async () => {
  const input = document(ruby(failure === "nested" ? ruby("a", "B") : "a".repeat(failure === "working limit" ? 65537 : 1), "C"), failure === "alignment" ? "unsupported" : "center");
  const previous = encode("existing PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(); let stderr = "";
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files)
      : await runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    const diagnostic = "stderr" in result ? result.stderr : stderr;
    assert.ok(diagnostic.includes(failure === "nested" ? "nested ODT ruby" : failure === "alignment" ? "ruby alignment" : "working limit"), diagnostic);
    assert.deepEqual(files.get("/input.odt"), input); assert.deepEqual(files.get("/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally { await fs.destroy(); }
});
