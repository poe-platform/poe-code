import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {CosByteLexer, dictGet, parseContentOperators, PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-shaped-smallcaps/wasm-latin.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const encode = (value: string) => new TextEncoder().encode(value);
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-shaped-smallcaps/${name}.docx`, import.meta.url)));

// Recorded actual WASM output: @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; LibreOfficeDev 24.8.8.0.0.
// Keep Latin run geometry separate from unrelated Arabic size/space differences.
for (const route of ["command", "file", "async", "sync"] as const) test(`mixed Arabic small caps match WASM through ${route}`, async () => {
  let arabic: {unicode: string; fontSize: number; width: number}[] | undefined;
  for (const name of ["plain", "direct", "inherited", "reset", "latin", "size24"] as const) {
    const input = await fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    try {
      const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
          : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
      const streams = [pdf.getPage(0).getRawContentStream()];
      for (const {value} of pdf.cos.objects.values()) if (value.kind === "stream") {
        const subtype = dictGet(value.dict, "Subtype");
        if (subtype?.kind === "name" && subtype.decoded === "Form") streams.push(pdf.cos.decodeStream(value));
      }
      for (const bytes of streams) {
        const lexer = new CosByteLexer(bytes), operators: string[] = [];
        let depth = 0;
        for (let token = lexer.nextToken(); token; token = lexer.nextToken()) if (token.kind === "keyword") {
          operators.push(token.value);
          if (token.value === "BT") { assert.equal(depth, 0); depth++; }
          if (token.value === "ET") { assert.equal(depth, 1); depth--; }
        }
        assert.equal(depth, 0);
        assert.deepEqual(operators, [...parseContentOperators(bytes)].map(op => op.operator), "legal PDF token boundaries");
      }
      const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n");
      const latin = reference[name].map(g => g.char).join("");
      assert.equal(text.trim(), `Before ${name === "latin" ? latin : `سلام ${latin} سلام`} After\nSecond body paragraph.`, `${route}/${name}: logical Arabic and rendered Latin`);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const first = glyphs.findIndex(g => g.unicode === "A"), actual = glyphs.slice(first, first + 7);
      for (let i = 0; i < actual.length; i++) {
        const glyph = actual[i]!, expected = reference[name][i]!;
        assert.equal(glyph.unicode, expected.char);
        assert.ok(Math.abs(glyph.fontSize - expected.size) < 0.001, `${route}/${name}: ${glyph.unicode} size`);
        assert.ok(Math.abs(glyph.advanceWidth - expected.width) < 0.025, `${route}/${name}: ${glyph.unicode} width`);
        assert.ok(Math.abs(glyph.matrix[4] - actual[0]!.matrix[4] - expected.x) < 0.15, `${route}/${name}: ${glyph.unicode} placement`);
        assert.equal(glyph.baselineY, actual[0]!.baselineY);
      }
      const shapedArabic = glyphs.filter(g => [...g.unicode].some(c => c.codePointAt(0)! >= 0x600 && c.codePointAt(0)! <= 0x6ff))
        .map(g => ({unicode: g.unicode, fontSize: g.fontSize, width: g.advanceWidth}));
      if (name === "plain") arabic = shapedArabic;
      if (name !== "latin" && name !== "size24") assert.deepEqual(shapedArabic, arabic, "small caps preserve Arabic glyphs and metrics");
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(files.get("/input.docx"), original);
    } finally { await fs.destroy(); }
  }
});

const docx = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
const run = (text: string, properties = "", size = 12) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

for (const convert of [runSofficeCli, runSofficeCliSync]) test(`small-caps expansion preserves byte/style offsets and wrapping (${convert.name})`, async () => {
  const source = "سلام Ww éß ".repeat(12), outputs = [];
  for (const body of [run(source, "<w:smallCaps/>", 20), (run("سلام W", "", 20) + run("W", "", 16) + run(" ", "", 20) + run("Éẞ", "", 16) + run(" ", "", 20)).repeat(12)]) {
    const input = docx(`<w:p><w:pPr><w:ind w:left="5000"/></w:pPr>${body}${run("Tail", "<w:i/>", 16)}</w:p>`), files = new Map([["/input.docx", input]]);
    const result = await convert(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.every(g => g.matrix[4] >= 303 && g.matrix[4] + g.advanceWidth <= 559), "wrapped glyphs stay within margins");
    const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text)));
    assert.equal(text.join(" "), source.replaceAll("ß", "ẞ").toUpperCase() + "Tail");
    assert.ok(text.length > 1);
    outputs.push(glyphs.map(g => [g.unicode, g.fontSize, g.fontName, g.matrix]));
    assert.deepEqual(files.get("/input.docx"), input);
  }
  assert.deepEqual(outputs[0], outputs[1], "same appearance as explicitly sized capitals");
});

test("small-caps shaping preserves bounded working sets and cancellation", () => {
  const style = {start: 0, length: 8, bold: false, italic: false, smallCaps: true}, signal = new AbortController().signal;
  assert.throws(() => docxBidiText("سلام".repeat(16385), [style], false, signal), /paragraph working limit/);
  assert.throws(() => docxBidiText("سلام", Array.from({length: 65537}, () => style), false, signal), /style working limit/);
  const controller = new AbortController(); controller.abort();
  assert.throws(() => docxBidiText("سلام", [style], false, controller.signal), {name: "AbortError"});
});

for (const storage of ["small input", "forced spill"] as const)
for (const failure of ["output limit", "cancel publication"] as const) test(`mixed small caps preserve atomic output on ${failure} (${storage})`, async () => {
  const source = docx(`<w:p>${run("سلام Straße groß سلام", "<w:smallCaps/>")}</w:p>`);
  // A stored, unreferenced member exceeds the published 4 MiB and current 8 MiB caches.
  const input = storage === "forced spill" ? createStoredZipArchive({
    ...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(9 * 1024 * 1024)
  }) : source;
  const fs = createMemoryFuseFileSystem(), saved = encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), cancelled = new Error("cancel small caps publication");
  const scratch = new Set<unknown>(); let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
  fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
  if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) => publish(parent, name,
    (async function* () {for await (const bytes of chunks) {controller.abort(cancelled); yield bytes;}})(), options);
  try {
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? /limit/i : (error: unknown) => error === cancelled);
    if (storage === "forced spill") assert.ok(created > 0, "large input must exercise scratch-file cleanup");
    assert.equal(closed, created); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const convert of [runSofficeCli, runSofficeCliSync]) test(`mixed all-caps takes precedence over small caps (${convert.name})`, async () => {
  const input = docx(`<w:p>${run("سلام Abc xyz سلام", "<w:caps/><w:smallCaps/>")}</w:p>`), files = new Map([["/input.docx", input]]);
  const result = await convert(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join(""), "سلام ABC XYZ سلام");
  assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.every(g => g.fontSize === 12));
});

test("expanded small caps keep per-byte widths, following styles, and Arabic combining marks", () => {
  const text = "السَّلَامُ éß Tail", before = encode("السَّلَامُ éß ").length, length = encode(text).length;
  const styles = [{start: 0, length: before, bold: false, italic: false, size: 12, smallCaps: true},
    {start: before, length: length - before, bold: false, italic: true, size: 16}];
  const shaped = docxBidiText(text, styles, false, new AbortController().signal)!;
  const line = shaped.line(0, length), plain = docxBidiText(text, styles.map(s => ({...s, smallCaps: false})), false, new AbortController().signal)!.line(0, length);
  assert.equal(line.text, "السَّلَامُ Éẞ Tail");
  const arabic = (glyphs: typeof line.glyphs) => glyphs.filter(g => g.unicode.codePointAt(0)! >= 0x600 && g.unicode.codePointAt(0)! <= 0x6ff).map(g => [g.id, g.unicode, g.x, g.y, g.size, g.advance]);
  assert.deepEqual(arabic(line.glyphs), arabic(plain.glyphs));
  assert.equal(shaped.fontAt(before)!.style, styles[1]);
  const tail = shaped.line(before, length);
  assert.equal(tail.text, "Tail"); assert.ok(tail.glyphs.every(g => g.size === 16 && g.style?.italic));
  let width = 0;
  for (let byte = 0; byte < length; byte++) width += shaped.widthAt(byte);
  assert.ok(Math.abs(width - line.width) < 1e-8, "expanded characters charge their original byte once");
  assert.ok(Math.abs(shaped.line(0, before).width - line.anchor(before)) < 1e-8);
});
