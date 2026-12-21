import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-note-kerning/wasm-metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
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
// Actual LibreOffice WASM 24.8.8, converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; compact recorded glyphs, no runtime oracle.
for (const route of ["command", "sync", "file", "async"] as const)
for (const [name, pages] of Object.entries(measurements).filter(([name]) => route === "command" || route === "sync" || name.endsWith("-1")))
it(`preserves note kerning ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-kerning/${name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, pages.length);
  for (const [page, expected] of pages.entries()) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g[0]).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const [char, x, y, size, font] = expected[index]!;
      assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.3, `${index} ${char}: x ${glyph.matrix[4]} expected ${x}`);
      assert.ok(Math.abs(glyph.baselineY - Number(y)) < 0.15, `${index} ${char}: y ${glyph.baselineY} expected ${y}`);
      assert.equal(glyph.fontSize, size);
      assert.equal(glyph.fontName.replaceAll("-", ""), font);
    }
  }
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function note(kind: "footnote" | "endnote", body: string, styles = "", width = 12240, paragraph = "", defaults = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/></w:r>${body}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>${styles}</w:styles>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} inherits kerning, honors zero reset and measures wrapping (${route})`, async () => {
  const style = '<w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:kern w:val="96"/></w:rPr></w:style><w:style w:type="character" w:styleId="Kern"><w:name w:val="Kern"/><w:basedOn w:val="Base"/></w:style>';
  const layouts = [];
  for (const property of ['<w:rStyle w:val="Kern"/>', '<w:rStyle w:val="Kern"/><w:kern w:val="0"/>', '<w:kern w:val="1"/>']) {
    const pdf = await convert(note(kind, '<w:r><w:br/></w:r>' + run("AVATAR To WA After", property), style, 5140), route);
    const glyphs = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
    const start = glyphs.findIndex(g => g.unicode === "A");
    assert.ok(start > 0);
    const lines = new Map<number, string>();
    for (const glyph of glyphs.slice(start)) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
    layouts.push([...lines.values()].map(line => line.trim()));
  }
  assert.deepEqual(layouts, [["AVATAR To WA After"], ["AVATAR To WA", "After"], ["AVATAR To WA After"]]);
});

for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const source of ["defaults", "paragraph"] as const)
it(`${kind} inherits ${source} kerning without leaking through a direct reset (${route})`, async () => {
  const kern = '<w:kern w:val="96"/>';
  const styles = source === "paragraph" ? `<w:style w:type="paragraph" w:styleId="Base"><w:rPr>${kern}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Note"><w:basedOn w:val="Base"/></w:style>` : "";
  const body = run("AVATAR To WA") + '<w:r><w:br/></w:r>' + run("AVATAR To WA", '<w:kern w:val="0"/>') + '<w:r><w:br/></w:r>' + run("AVATAR To WA");
  const pdf = await convert(note(kind, body, styles, 12240, source === "paragraph" ? '<w:pStyle w:val="Note"/>' : "", source === "defaults" ? kern : ""), route);
  const glyphs = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
  const text = glyphs.map(g => g.unicode).join("");
  let start = text.indexOf("AVATAR");
  for (const advance of [74.436, 79.908, 74.436]) {
    assert.ok(start >= 0);
    assert.ok(Math.abs(glyphs[start + 11]!.matrix[4] - glyphs[start]!.matrix[4] - advance) < 0.2);
    assert.ok(glyphs.slice(start, start + 12).every(g => g.fontSize === 12 && g.baselineY === glyphs[start]!.baselineY));
    start = text.indexOf("AVATAR", start + 12);
  }
});

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`${kind} kerning retains bounded storage and atomic output: ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = note(kind, run("AVATAR To WA", '<w:kern w:val="1"/>')), previous = encode("existing PDF");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw new Error("note storage failed");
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
      assert.equal((await operation).exitCode, 0);
      assert.ok(reads > 0 && writes > 0 && published > 0);
      assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).extractText().includes("AVATAR"));
    } else {
      if (failure === "storage") {
        assert.equal((await operation).exitCode, 1);
        assert.ok(stderr.includes("note storage failed"));
      } else await assert.rejects(operation, failure === "cancel publication" ? {name: "AbortError"} : /Output byte limit exceeded/);
      if (failure === "cancel publication") assert.ok(published > 0);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
