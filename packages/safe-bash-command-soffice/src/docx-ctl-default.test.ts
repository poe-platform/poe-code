import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-ctl-default/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = (name: keyof typeof reference) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-ctl-default/${name}.docx`, import.meta.url)));

// Recorded actual LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Only the omitted CTL
// face/size and affected geometry are compared; other fixture gaps are separate.
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes), expected = reference[name];
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const body = glyphs.slice(0, -22), following = glyphs.slice(-22);
  assert.equal(following.map(g => g.unicode).join(""), "Second body paragraph.");
  const close = (actual: number, target: number, tolerance: number, label: string) =>
    assert.ok(Math.abs(actual - target) < tolerance, `${label}: ${actual}, expected ${target}`);
  close(body[0]!.baselineY, expected.firstBaseline, 0.1, "first baseline");
  close(body.at(-1)!.baselineY, expected.lastBaseline, 0.1, "last baseline");
  close(following[0]!.baselineY, expected.followingBaseline, 0.25, "following baseline");
  const text = body.map((g, i) => `${i && g.baselineY !== body[i - 1]!.baselineY ? " " : ""}${g.unicode}`).join("");
  const suffix = name === "no-after" ? "" : name === "no-leading-space" ? "After" : " After";
  assert.equal(text, name === "no-after" ? `Before ${"سلام ABC سلام ".repeat(8)}`.trimEnd() : `Before ${"سلام ABC سلام ".repeat(8)}${suffix}`);
  const arabic = body.filter(g => g.unicode.trim() && g.fontName.includes("DejaVu"));
  assert.equal(arabic.length, 48);
  const last = arabic.slice(-3).sort((a, b) => a.matrix[4] - b.matrix[4]);
  const oracle = expected.arabic;
  for (const [i, glyph] of last.entries()) {
    assert.ok(glyph.outline);
    const xs = glyph.outline.segments.flatMap(s => ["x", "x1", "x2"].flatMap(k => k in s ? [(s as unknown as Record<string, number>)[k]! - glyph.matrix[4]] : []));
    const ys = glyph.outline.segments.flatMap(s => ["y", "y1", "y2"].flatMap(k => k in s ? [(s as unknown as Record<string, number>)[k]! - glyph.baselineY] : []));
    for (const [j, bound] of [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].entries())
      close(bound, oracle[i]!.bounds[j]!, 0.002, "Arabic outline bound");
    assert.ok(glyph.unicode.includes(oracle[i]!.text));
    assert.equal(glyph.fontSize, 12);
    close(glyph.advanceWidth, oracle[i]!.advance, 0.025, "Arabic advance");
    close(glyph.matrix[4], oracle[i]!.x, 0.6, "Arabic x");
  }
  if (name !== "no-after") {
    assert.equal(body.slice(-5).map(g => g.unicode).join(""), "After");
    assert.ok(body.slice(-5).every(g => g.fontSize === 12 && g.fontName.endsWith("LiberationSans")));
    close(body.at(-5)!.matrix[4], expected.afterX!, 0.6, "After x");
  }
  if (name !== "no-after" && name !== "no-leading-space") {
    const space = body.at(-6)!, target = expected.space!;
    assert.equal(space.unicode, " ");
    assert.ok(space.fontName.endsWith(target.font), space.fontName);
    assert.equal(space.fontSize, target.size);
    close(space.advanceWidth, target.advance, 0.025, "space advance");
    close(space.matrix[4], target.x, 0.6, "space x");
  }
}

// Sync and file cover both renderers; shared wrappers retain the original fallback control.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[])
if (route === "sync" || route === "file" || name === "original")
test(`neutral CTL defaults match WASM: ${name} (${route})`, async () => {
  const input = fixture(name), original = input.slice();
  if (route === "async" || route === "sync") {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    appearance(files.get("/input.pdf")!, name);
    assert.deepEqual(files.get("/input.docx"), original);
    return;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    appearance(await readFuseFile(fs, "/input.pdf"), name);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync"] as const)
for (const [name, defaults, paragraph, character, direct, font, size] of [
  ["locale default", '<w:lang w:bidi="ar-SA"/>', "", "", "", "NotoSans-Regular", 11],
  ["unspecified locale", "", "", "", "", "LiberationSans", 12],
  ["other locale", '<w:lang w:bidi="he-IL"/>', "", "", "", "LiberationSans", 12],
  ["default family", '<w:rFonts w:cs="DejaVu Sans"/><w:lang w:bidi="ar-SA"/>', "", "", "", "DejaVuSans", 11],
  ["paragraph family", '<w:lang w:bidi="ar-SA"/>', '<w:rFonts w:cs="DejaVu Sans"/>', "", "", "DejaVuSans", 11],
  ["character family", '<w:lang w:bidi="ar-SA"/>', '<w:rFonts w:cs="Noto Sans"/>', '<w:rFonts w:cs="DejaVu Sans"/>', "", "DejaVuSans", 11],
  ["direct family and size", '<w:lang w:bidi="ar-SA"/>', '<w:rFonts w:cs="DejaVu Sans"/>', "", '<w:rFonts w:ascii="Arial" w:cs="Noto Sans"/><w:szCs w:val="24"/>', "NotoSans-Regular", 12],
  ["character locale", "", "", '<w:lang w:bidi="ar-SA"/>', "", "NotoSans-Regular", 11],
  ["direct locale override", '<w:lang w:bidi="ar-SA"/>', "", "", '<w:lang w:bidi="he-IL"/>', "LiberationSans", 12]
] as const) test(`CTL attributes inherit independently: ${name} (${route})`, async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const input = createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}"><w:docDefaults><w:rPrDefault><w:rPr><w:szCs w:val="22"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${paragraph}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="P"><w:name w:val="P"/><w:basedOn w:val="Base"/><w:rPr><w:rFonts w:ascii="Arial"/><w:lang w:val="en-US"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="BaseC"><w:name w:val="BaseC"/><w:rPr>${character}</w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:basedOn w:val="BaseC"/><w:rPr><w:rFonts w:ascii="Arial"/><w:lang w:val="en-US"/></w:rPr></w:style></w:styles>`),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:p><w:pPr><w:pStyle w:val="P"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:ascii="Arial" w:cs="DejaVu Sans"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>سلام</w:t></w:r>
      <w:r><w:rPr><w:rStyle w:val="C"/>${direct.includes("<w:rFonts") ? "" : '<w:rFonts w:ascii="Arial"/>'}${direct.includes("<w:lang") ? "" : '<w:lang w:val="en-US"/>'}<w:sz w:val="24"/>${direct}</w:rPr><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:body></w:document>`)
  });
  const files = new Map([["/input.docx", input]]);
  // The asynchronous Map API routes DOCX through the retained file implementation.
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const space = glyphs.at(-6)!;
  assert.equal(space.unicode, " ");
  assert.ok(space.fontName.endsWith(font), space.fontName);
  assert.equal(space.fontSize, size);
  assert.ok(glyphs.slice(-5).every(g => g.fontName.endsWith("LiberationSans") && g.fontSize === 12));
});

for (const failure of ["limit", "cancel", "storage"] as const) test(`CTL fallback ${failure} preserves source and published output`, async t => {
  const input = fixture("original"), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let injected = false, largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("NotoSans-Regular")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("CTL fallback storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(args, {filesystem: fs, signal: controller.signal,
      limits: failure === "limit" ? {maxOutputBytes: 1000} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected, "failure occurs during CTL font publication");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

test("buffered CTL cancellation preserves source and previous output", async () => {
  const input = fixture("original"), previous = new TextEncoder().encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), controller = new AbortController();
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort();
  await assert.rejects(conversion, {name: "AbortError"});
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", previous]]));
});
