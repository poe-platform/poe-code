import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import references from "./fixtures/docx-mixed-leading/wasm.json" with {type: "json"};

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
// Recorded LibreOffice WASM 24.8.8, converter 2.7.2, source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Keep first/following
// baselines and glyph geometry alongside the mixed-line regression.
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of route === "command" || route === "sync" ? references : references.slice(3, 4))
it(`matches mixed-font proportional leading: ${reference.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-mixed-leading/${reference.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), reference.glyphs.map(g => g.text).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    const expected = reference.glyphs[index]!;
    assert.equal(glyph.fontSize, expected.size);
    assert.equal(glyph.fontName.replaceAll("-", ""), expected.font);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.3, `glyph ${index} x`);
    assert.ok(Math.abs(page.height - glyph.baselineY - expected.y) < 0.051,
      `glyph ${index} baseline ${page.height - glyph.baselineY}, expected ${expected.y}`);
  }
});

const encode = (value: string) => new TextEncoder().encode(value);
function document(lines: number, bottom = 1440, mixedFirst = true, mixedFollowing = true) {
  const run = (text: string, family: string) => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const body = Array.from({length: lines}, (_, index) => run("HH", "Courier New") + ((index === 0 ? mixedFirst : mixedFollowing) ? run("AA", "Arial") : "")).join("<w:r><w:br/></w:r>");
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:widowControl w:val="0"/><w:spacing w:before="0" w:after="0" w:line="480"/></w:pPr>${body}</w:p><w:sectPr><w:pgSz w:w="7200" w:h="15840"/><w:pgMar w:top="1440" w:bottom="${bottom}" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
}
for (const route of ["command", "sync"] as const) {
  it(`does not accumulate mixed-font leading over ten lines (${route})`, async () => {
    const pdf = await convert(document(10), route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "HHAA".repeat(10));
    const baselines = [...new Set(glyphs.map(g => g.baselineY))];
    assert.equal(baselines.length, 10);
    baselines.forEach((y, index) => assert.ok(Math.abs(y - (708.75 - index * 28.65)) < 0.002, `line ${index}: ${y}`));
  });
  it(`fits the complete mixed-font descent at the page boundary (${route})`, async () => {
    // The third baseline is 651.45pt, with a 3.6pt descent. A 647.85pt
    // bottom margin fits exactly; moving it up one twip moves the whole line.
    for (const [bottom, counts] of [[12957, [3, 1]], [12958, [2, 2]]] as const) {
      const pdf = await convert(document(4, bottom), route);
      assert.equal(pdf.pageCount, 2);
      for (let index = 0; index < pdf.pageCount; index++) {
        const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
        assert.equal(glyphs.map(g => g.unicode).join(""), "HHAA".repeat(counts[index]!));
        assert.ok(glyphs.at(-1)!.baselineY - 3.6 >= bottom / 20 - 0.00001);
      }
    }
  });
  it(`preserves mixed-to-mono leading (${route})`, async () => {
    const glyphs = (await convert(document(3, 1440, true, false), route)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "HHAAHHHH");
    const baselines = [...new Set(glyphs.map(g => g.baselineY))];
    assert.deepEqual(baselines.map(y => Math.round(y * 100) / 100), [708.75, 681.55, 654.35]);
  });
}
for (const failure of ["storage", "cancellation", "output limit"] as const)
it(`keeps mixed-font input and prior output on ${failure}, with bounded writes`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(3), previous = encode("existing PDF");
  const write = PagedStorage.prototype.write;
  let injected = false, largest = 0;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largest = Math.max(largest, bytes.length);
    if (new TextDecoder().decode(bytes).includes("%PDF-")) {
      injected = true;
      if (failure === "storage") throw new Error("mixed-font storage failed");
      if (failure === "cancellation") controller.abort();
    }
    await write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const run = async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      fs, cwd: "/", env: {}, command: "soffice", signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "storage") {assert.equal((await run()).exitCode, 1); assert.ok(stderr.includes("mixed-font storage failed"));}
    else await assert.rejects(run, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected);
    assert.ok(largest <= 16384, `largest write: ${largest}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
