import assert from "node:assert/strict";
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
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024});
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded @matbee/libreoffice-converter 2.7.2 WASM output; no native oracle.
const references = JSON.parse(await readFile(new URL("./fixtures/docx-ruby-notes/wasm.json", import.meta.url), "utf8")) as {
  name: string; glyphs: {text: string; x: number; y: number; size: number}[]; separator: number[];
}[];
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references.filter(value => route === "command" || route === "sync" || value.name.endsWith("center"))) {
  it(`lays out ruby notes ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-ruby-notes/${reference.name}.docx`, import.meta.url)));
    const pdf = await convert(input, route), display = pdf.getPage(0).evaluateDisplayList(), glyphs = display.glyphs.filter(g => g.unicode.trim());
    const expected = reference.glyphs.filter(g => g.text.trim());
    assert.equal(pdf.pageCount, 1);
    const separator = display.paths.flatMap(path => path.segments).find(segment => segment.kind === "rect");
    assert.ok(separator?.kind === "rect");
    const bounds = [separator.x, 792 - separator.y - separator.height, separator.x + separator.width, 792 - separator.y];
    for (const [index, value] of bounds.entries()) assert.ok(Math.abs(value - reference.separator[index]!) < 0.06, `separator ${index}: ${value} vs ${reference.separator[index]}`);
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const target = expected[index]!;
      assert.equal(glyph.fontSize, target.size, `${index} ${target.text} size`);
      assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3, `${index} ${target.text} x: ${glyph.matrix[4]} vs ${target.x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - target.y) < 0.06, `${index} ${target.text} y: ${792 - glyph.baselineY} vs ${target.y}`);
    }
  });
}

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`ruby ${kind} retains bounded storage and atomic output: ${failure}`, async t => {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024}), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-ruby-notes/ruby-next-${kind}-center.docx`, import.meta.url))), previous = encode("existing PDF");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw new Error("ruby storage failed");
    return write.call(this, position, bytes);
  });
  const publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel publication") controller.abort();
        yield bytes;
      }
    })(), options);
    let stderr = "";
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "none") {
      assert.equal((await operation).exitCode, 0, stderr);
      assert.ok(reads > 0 && writes > 0 && published > 0);
      assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.some(g => g.unicode === "h" && g.fontSize === 6));
    } else {
      if (failure === "storage") {
        assert.equal((await operation).exitCode, 1);
        assert.ok(stderr.includes("ruby storage failed"));
      } else await assert.rejects(operation, failure === "cancel publication" ? {name: "AbortError"} : /Output byte limit exceeded/);
      if (failure === "cancel publication") assert.ok(published > 0);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ruby = (annotation: string, base: string, alignment = "center") => `<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="${alignment}"/></w:rubyPr><w:rt>${annotation}</w:rt><w:rubyBase>${base}</w:rubyBase></w:ruby></w:r>`;
function document(kind: "footnote" | "endnote", content: string, width = 432) {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="${(522 - width) * 20}" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${content}</w:p></w:${kind}></w:${kind}s>`)
  });
}
for (const kind of ["footnote", "endnote"] as const)
for (const route of ["command", "sync"] as const)
it(`wraps ruby ${kind} as one pair and preserves independent run fonts (${route})`, async () => {
  const content = run("Before ") + ruby(run("a b", '<w:rFonts w:ascii="Courier New"/><w:sz w:val="12"/><w:b/>'), run("C D", '<w:rFonts w:ascii="Times New Roman"/><w:sz w:val="24"/>')) + run(" after");
  const glyphs = (await convert(document(kind, content, 45), route)).getPage(0).evaluateDisplayList().glyphs;
  const a = glyphs.find(g => g.unicode === "a")!, b = glyphs.find(g => g.unicode === "b")!, c = glyphs.find(g => g.unicode === "C")!, d = glyphs.find(g => g.unicode === "D")!;
  assert.equal(a.fontSize, 6); assert.ok(a.fontName.includes("Mono") && a.fontName.includes("Bold"));
  assert.equal(c.fontSize, 12); assert.ok(c.fontName.includes("Serif"));
  assert.equal(a.baselineY, b.baselineY); assert.equal(c.baselineY, d.baselineY);
  assert.ok(a.baselineY > c.baselineY);
  assert.ok(glyphs.filter(g => g.unicode === "B").at(-1)!.baselineY > a.baselineY);
  assert.ok(glyphs.filter(g => g.unicode === "a").at(-1)!.baselineY < c.baselineY);
});
for (const kind of ["footnote", "endnote"] as const)
for (const route of ["file", "sync"] as const)
for (const failure of ["too wide", "working limit", "alignment", "nested", "drawing"] as const)
it(`rejects unsupported ruby ${kind} atomically: ${failure} (${route})`, async () => {
  const content = failure === "drawing" ? "<w:r><w:drawing/></w:r>" : failure === "nested" ? ruby(ruby(run("a"), run("B")), run("C"))
    : ruby(run("a".repeat(failure === "working limit" ? 65537 : failure === "too wide" ? 100 : 1), '<w:sz w:val="12"/>'), run("B"), failure === "alignment" ? "rightVertical" : "center");
  const input = document(kind, content, 45), previous = encode("existing PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(); let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files)
      : await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.ok(("stderr" in result ? result.stderr : stderr).includes(kind === "footnote" && failure !== "drawing" && (route === "sync" || failure === "too wide" || failure === "working limit") ? "note does not fit" : failure === "drawing" ? "expected one inline picture" : failure === "too wide" ? "ruby: wider" : failure === "working limit" ? "working limit" : failure === "alignment" ? "ruby alignment" : "nested DOCX ruby"), "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), input); assert.deepEqual(files.get("/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});


for (const kind of ["footnote", "endnote"] as const)
for (const route of ["command", "sync"] as const)
it(`keeps consecutive ruby ${kind} pairs and enclosing run styles separate (${route})`, async () => {
  const first = ruby(run("ab", '<w:sz w:val="12"/>'), run("CD"));
  const second = ruby(run("ef", '<w:sz w:val="16"/>'), run("GH"));
  const wrapped = `<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="32"/><w:i/></w:rPr><w:t>X</w:t>${first.slice(5, -6)}<w:t>Y</w:t></w:r>`;
  const glyphs = (await convert(document(kind, first + second + wrapped), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), `Body${kind === "footnote" ? "11" : "ii"}abCDefGHXabCDY`);
  const note = glyphs.slice(6);
  assert.equal(note[0]!.fontSize, 6); assert.equal(note[4]!.fontSize, 8);
  assert.ok(note[4]!.matrix[4] > note[3]!.matrix[4], "the second ruby pair follows the first");
  for (const glyph of glyphs.filter(g => g.unicode === "X" || g.unicode === "Y")) {
    assert.equal(glyph.fontSize, 16);
    assert.ok(glyph.fontName.includes("Mono") && glyph.fontName.includes("Italic"));
  }
});
