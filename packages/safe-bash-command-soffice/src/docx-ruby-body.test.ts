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
const references = JSON.parse(await readFile(new URL("./fixtures/docx-ruby-body/wasm.json", import.meta.url), "utf8")) as {
  name: string; glyphs: {text: string; x: number; y: number; size: number}[];
}[];
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references.filter(value => route === "command" || route === "sync" || value.name.endsWith("center"))) {
  it(`lays out ruby body ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-ruby-body/${reference.name}.docx`, import.meta.url)));
    const pdf = await convert(input, route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    const expected = reference.glyphs.filter(g => g.text.trim());
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const target = expected[index]!;
      assert.equal(glyph.fontSize, target.size, `${index} ${target.text} size`);
      assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3, `${index} ${target.text} x: ${glyph.matrix[4]} vs ${target.x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - target.y) < 0.06, `${index} ${target.text} y: ${792 - glyph.baselineY} vs ${target.y}`);
    }
  });
}

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ruby = (annotation: string, base: string, alignment = "center", sizes = "") => `<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="${alignment}"/>${sizes}</w:rubyPr><w:rt>${annotation}</w:rt><w:rubyBase>${base}</w:rubyBase></w:ruby></w:r>`;
function document(content: string, width = 432) {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p>${content}</w:p><w:sectPr><w:pgSz w:w="${(width + 180) * 20}" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Annotation"><w:name w:val="Annotation"/><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="16"/><w:b/><w:color w:val="123456"/></w:rPr></w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const)
for (const alignment of ["left", "center", "right", "distributeSpace", "distributeLetter"])
for (const longAnnotation of [false, true]) {
  it(`aligns the shorter ruby row, preserving faces and sizes: ${alignment}, ${longAnnotation} (${route})`, async () => {
    const annotation = longAnnotation ? "ANNOTATION" : "AN", base = longAnnotation ? "Z" : "Zebra";
    const input = document(run("X ") + ruby(run(annotation, '<w:rStyle w:val="Annotation"/>'), run(base, '<w:rFonts w:ascii="Times New Roman"/><w:sz w:val="36"/>'), alignment) + run(" Y"));
    const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), `X ${annotation}${base} Y`);
    const upper = glyphs.slice(2, 2 + annotation.length), lower = glyphs.slice(2 + annotation.length, 2 + annotation.length + base.length);
    assert.ok(upper.every(g => g.fontSize === 8 && g.fontName.includes("Mono") && g.fontName.includes("Bold")));
    assert.ok(lower.every(g => g.fontSize === 18 && g.fontName.includes("Serif")));
    assert.deepEqual(Object.values(upper[0]!.color!).map(value => Math.round(value * 255)), [18, 52, 86]);
    assert.ok(upper[0]!.baselineY > lower[0]!.baselineY);
    assert.equal(glyphs[0]!.baselineY, lower[0]!.baselineY);
    assert.equal(glyphs.at(-1)!.baselineY, lower[0]!.baselineY);
    const left = (row: typeof glyphs) => row[0]!.matrix[4];
    const right = (row: typeof glyphs) => row.at(-1)!.matrix[4] + row.at(-1)!.advanceWidth;
    if (alignment === "left") assert.ok(Math.abs(left(upper) - left(lower)) < 0.06);
    if (alignment === "right") assert.ok(Math.abs(right(upper) - right(lower)) < 0.06);
    if (alignment === "distributeLetter" && !longAnnotation) {
      assert.ok(Math.abs(left(upper) - left(lower)) < 0.06);
      assert.ok(Math.abs(right(upper) - right(lower)) < 0.06);
    }
    if (alignment === "center" || alignment === "distributeSpace") assert.ok(Math.abs(left(upper) + right(upper) - left(lower) - right(lower)) < 0.06);
    assert.ok(glyphs.at(-1)!.matrix[4] >= Math.max(right(upper), right(lower)));
  });
}
for (const route of ["command", "sync"] as const) {
  it(`keeps consecutive ruby pairs and mixed run styles in source order (${route})`, async () => {
    const first = ruby(run("ab", '<w:sz w:val="12"/>') + run("CD", '<w:sz w:val="18"/><w:b/>'), run("EF", '<w:sz w:val="24"/>') + run("gh", '<w:sz w:val="30"/><w:i/>'));
    const second = ruby(run("jk", '<w:sz w:val="10"/>'), run("LM", '<w:sz w:val="36"/>'));
    const glyphs = (await convert(document(run("X ") + first + second + run(" Y")), route)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "X abCDEFghjkLM Y");
    assert.deepEqual(glyphs.filter(g => g.unicode.trim()).map(g => g.fontSize), [12, 6, 6, 9, 9, 12, 12, 15, 15, 5, 5, 18, 18, 12]);
    assert.ok(glyphs.find(g => g.unicode === "C")!.fontName.includes("Bold"));
    assert.ok(glyphs.find(g => g.unicode === "g")!.fontName.includes("Italic"));
    assert.ok(glyphs.find(g => g.unicode === "L")!.matrix[4] > glyphs.find(g => g.unicode === "h")!.matrix[4]);
  });
  it(`wraps a ruby pair intact, including spaces inside either row (${route})`, async () => {
    const input = document(run("Before ") + ruby(run("a b", '<w:sz w:val="12"/>'), run("C D", '<w:sz w:val="24"/>')) + run(" after"), 45);
    const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
    const first = glyphs[0]!, a = glyphs.find(g => g.unicode === "a")!, b = glyphs.find(g => g.unicode === "b")!, c = glyphs.find(g => g.unicode === "C")!, d = glyphs.find(g => g.unicode === "D")!, after = glyphs.filter(g => g.unicode === "a").at(-1)!;
    assert.equal(a.baselineY, b.baselineY);
    assert.equal(c.baselineY, d.baselineY);
    assert.ok(first.baselineY > a.baselineY && a.baselineY > c.baselineY && c.baselineY > after.baselineY);
    assert.ok(Math.abs(c.matrix[4] - 90.1) < 0.06);
    assert.ok(glyphs.every(g => g.matrix[4] >= 90 && g.matrix[4] < 135));
  });
}
for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`ruby retains bounded storage and atomic output: ${failure}`, async t => {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024}), controller = new AbortController();
  const input = document(run("Before ") + ruby(run("hint", '<w:sz w:val="12"/>'), run("Base")) + run(" after")), previous = encode("existing PDF");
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

for (const route of ["command", "sync"] as const) it(`uses ruby size properties without leaking them to neighboring runs (${route})`, async () => {
  const input = document(run("X") + ruby(run("ab", '<w:sz w:val="40"/>'), run("CD", '<w:sz w:val="16"/>'), "center", '<w:hps w:val="10"/><w:hpsBaseText w:val="30"/><w:hpsRaise w:val="99"/>') + run("Y"));
  const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(g => g.fontSize), [12, 5, 5, 15, 15, 12]);
  assert.ok(glyphs[1]!.baselineY - glyphs[3]!.baselineY < 20, "font bands determine placement, independent of hpsRaise");
});
for (const route of ["file", "sync"] as const)
for (const failure of ["too wide", "working limit", "alignment", "nested"] as const)
it(`rejects unsupported ruby atomically: ${failure} (${route})`, async () => {
  const content = failure === "nested" ? ruby(ruby(run("a"), run("B")), run("C"))
    : ruby(run("a".repeat(failure === "working limit" ? 65537 : failure === "too wide" ? 100 : 1), '<w:sz w:val="12"/>'), run("B"), failure === "alignment" ? "rightVertical" : "center");
  const input = document(content, 45), previous = encode("existing PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(); let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files)
      : await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.ok(("stderr" in result ? result.stderr : stderr).includes(failure === "too wide" ? "ruby: wider" : failure === "working limit" ? "working limit" : failure === "alignment" ? "ruby alignment" : "nested DOCX ruby"));
    assert.deepEqual(files.get("/input.docx"), input); assert.deepEqual(files.get("/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const) {
  it(`preserves text before and after ruby inside its enclosing run (${route})`, async () => {
    const pair = ruby(run("hint", '<w:sz w:val="12"/>'), run("Base", '<w:sz w:val="24"/>')).slice(5, -6);
    const input = document(`<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="32"/><w:i/></w:rPr><w:t>Before</w:t>${pair}<w:t>After</w:t></w:r>`);
    const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "BeforehintBaseAfter");
    for (const glyph of [...glyphs.slice(0, 6), ...glyphs.slice(-5)]) {
      assert.equal(glyph.fontSize, 16);
      assert.ok(glyph.fontName.includes("Mono") && glyph.fontName.includes("Italic"));
    }
  });
  it(`reserves the taller annotation font above a smaller base (${route})`, async () => {
    const glyphs = (await convert(document(run("X ") + ruby(run("AB", '<w:sz w:val="48"/>'), run("cd", '<w:sz w:val="20"/>')) + run(" Y")), route)).getPage(0).evaluateDisplayList().glyphs;
    const upper = glyphs.find(g => g.unicode === "A")!, lower = glyphs.find(g => g.unicode === "c")!;
    assert.equal(upper.fontSize, 24); assert.equal(lower.fontSize, 10);
    assert.ok(upper.baselineY > lower.baselineY);
    assert.equal(lower.baselineY, glyphs[0]!.baselineY);
    assert.ok(glyphs[0]!.baselineY < 690, "full annotation height expands the first line");
  });
}
