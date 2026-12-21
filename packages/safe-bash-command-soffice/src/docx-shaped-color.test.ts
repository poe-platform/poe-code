import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
// Recorded LibreOffice WASM 2.7.2 (LibreOfficeDev 24.8.8.0.0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1): omitted, auto and
// explicit black paint RGB(0,0,0); explicit blue paints RGB(0,0,1).
const colors = [
  ["omitted", "", [0, 0, 0]],
  ["auto", '<w:color w:val="auto"/>', [0, 0, 0]],
  ["black", '<w:color w:val="000000"/>', [0, 0, 0]],
  ["blue", '<w:color w:val="0000FF"/>', [0, 0, 255]],
  ["inherited blue", '<w:rStyle w:val="Derived"/>', [0, 0, 255]],
  ["auto reset", '<w:rStyle w:val="Derived"/><w:color w:val="auto"/>', [0, 0, 0]],
  ["theme fallback", '<w:color w:val="112233" w:themeColor="accent1"/>', [17, 34, 51]],
  ["omitted after color", "", [0, 0, 0]]
] as const;
function document(text: string, rtl = false) {
  return createStoredZipArchive({
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="character" w:styleId="Blue"><w:name w:val="Blue"/><w:rPr><w:color w:val="0000FF"/></w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Blue"/></w:style></w:styles>'),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${colors.map(([, properties]) =>
      `<w:p><w:pPr><w:bidi w:val="${rtl ? 1 : 0}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/><w:sz w:val="24"/><w:em w:val="dot"/>${properties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`)
  });
}

for (const route of ["command", "file", "async", "sync"] as const)
for (const [script, text, rtl] of [["Arabic", "ABC سلام DEF", false], ["Hebrew", "ABC שלום DEF", false],
  ["Latin", "ABC GHI DEF", false], ["RTL Latin", "ABC GHI DEF", true]] as const)
test(`shaped body glyphs and emphasis retain authored colors: ${script}, ${route}`, async () => {
  const input = document(text, rtl), original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n").trim(), colors.map(() => text).join("\n"));
    const display = pdf.getPage(0).evaluateDisplayList();
    const baselines = [...new Set(display.glyphs.map(g => g.matrix[5]))].sort((a, b) => b - a);
    assert.equal(baselines.length, colors.length);
    const marksPerLine = display.paths.length / colors.length;
    assert.ok(Number.isInteger(marksPerLine) && marksPerLine > 0, "each line has default-color emphasis marks");
    const baselineGlyphs = display.glyphs.filter(g => g.matrix[5] === baselines[0]);
    for (const [row, [name, , expected]] of colors.entries()) {
      const glyphs = display.glyphs.filter(g => g.matrix[5] === baselines[row]);
      assert.deepEqual(glyphs.map(g => [g.unicode, g.matrix[4], g.fontSize, g.advanceWidth]),
        baselineGlyphs.map(g => [g.unicode, g.matrix[4], g.fontSize, g.advanceWidth]), `${name}: color preserves geometry and Unicode`);
      for (const glyph of glyphs) assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(c => Math.round(c * 255)), expected, `${name}: glyph ${glyph.unicode}`);
      for (const path of display.paths.slice(row * marksPerLine, (row + 1) * marksPerLine))
        assert.deepEqual([path.fillColor?.r, path.fillColor?.g, path.fillColor?.b].map(c => Math.round(c! * 255)), expected, `${name}: emphasis paint`);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const route of ["command", "file"] as const)
for (const failure of ["output limit", "cancel publication"] as const)
test(`shaped default color preserves source and atomic output: ${route}, ${failure}`, async t => {
  // Exercise backing-storage cleanup even when the fixture fits in the resident cache.
  const append = PagedStorage.prototype.append;
  t.mock.method(PagedStorage.prototype, "append", async function (this: PagedStorage, bytes: Uint8Array) {
    await this.prepare();
    return append.call(this, bytes);
  });
  const fs = createMemoryFuseFileSystem(), input = document("ABC سلام DEF"), original = input.slice(), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const controller = new AbortController(), cancelled = new Error("cancel shaped color publication");
    const scratch = new Set<unknown>(); let created = 0, closed = 0;
    const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
    fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
    if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) =>
      publish(parent, name, (async function* () {for await (const bytes of chunks) {controller.abort(cancelled); yield bytes;}})(), options);
    const options = failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "command" ? createSofficeCommand(options).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...options, ...io}),
    (error: unknown) => failure === "cancel publication" ? error === cancelled : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.ok(created > 0); assert.equal(closed, created); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
