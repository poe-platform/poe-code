import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import reference from "./fixtures/docx-latin-clusters/wasm.json" with {type: "json"};
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const encode = (value: string) => new TextEncoder().encode(value);
const docx = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
for (const route of ["command", "file", "async", "sync"] as const) test(`Latin accent clusters convert and wrap through ${route}`, async () => {
  for (const properties of ["", "<w:caps/>", "<w:smallCaps/>", "<w:b/>", "<w:i/>", "<w:b/><w:i/>"]) {
    const text = "Café q̇ á ó ú à ê ñ ü å ç š ā ă ő ą ạ q̈ ".repeat(3).trim();
    const input = docx(`<w:p><w:pPr><w:ind w:left="5000"/></w:pPr>${run(text, properties)}</w:p>`);
    const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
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
      const lines = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text)));
      assert.ok(lines.length > 1);
      const expected = properties.includes("Caps") || properties.includes("caps") ? text.toUpperCase() : text;
      assert.equal(lines.join(" ").normalize("NFC"), expected.normalize("NFC"));
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      for (let i = 0; i < glyphs.length; i++) if (["̇", "̈"].includes(glyphs[i]!.unicode)) {
        const mark = glyphs[i]!, base = glyphs[i - 1]!;
        assert.equal(mark.advanceWidth, 0);
        assert.ok(Math.abs(mark.fontSize - 12) < 0.001);
        assert.ok(Math.abs(mark.matrix[4] - base.matrix[4]) < base.advanceWidth);
        assert.ok(Math.abs(mark.baselineY - base.baselineY) < base.fontSize);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(files.get("/input.docx"), original);
    } finally {await fs.destroy();}
  }
});
test("Latin cluster shaping is bounded and cancellable", () => {
  const signal = new AbortController().signal;
  assert.throws(() => docxBidiText("q̇".repeat(32769), [], false, signal), /paragraph working limit/);
  assert.throws(() => docxBidiText("q̇", Array.from({length: 65537}, () => ({start: 0, length: 3, bold: false, italic: false})), false, signal), /style working limit/);
  const controller = new AbortController(); controller.abort();
  assert.throws(() => docxBidiText("q̇", [], false, controller.signal), {name: "AbortError"});
});
for (const storage of ["small input", "forced spill"] as const)
for (const failure of ["output limit", "cancel publication"] as const) test(`Latin clusters preserve atomic output on ${failure} (${storage})`, async () => {
  const source = docx(`<w:p>${run("Café q̇ á ó ú à ü ç q̈", "<w:smallCaps/>")}</w:p>`);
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


// Recorded actual LibreOffice WASM 24.8.8.0.0, converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Its mark extraction
// attaches text to the base and leaves the painted mark empty; compare the
// whole logical string canonically and each painted glyph's geometry.
for (const route of ["async", "sync", "command", "file"] as const) test(`Latin cluster controls match recorded WASM (${route})`, async () => {
  for (const [name, expected] of Object.entries(reference)) {
    if ((route === "command" || route === "file") && name !== "caps-acute-nfc") continue;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-latin-clusters/${name}.docx`, import.meta.url)));
    const original = input.slice(), files = new Map<string, Uint8Array>([["/input.docx", input]]);
    if (route === "sync" || route === "async") {
      const result = await (route === "sync" ? runSofficeCliSync(args, files) : runSofficeCli(args, files));
      assert.equal(result.exitCode, 0, `${name}: ${result.stderr}`);
    } else {
      const fs = createMemoryFuseFileSystem();
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      try {
        await writeFuseFile(fs, "/input.docx", input);
        const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
        assert.equal(result.exitCode, 0, `${name}: ${stderr}`);
        files.set("/input.pdf", await readFuseFile(fs, "/input.pdf"));
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      } finally {await fs.destroy();}
    }
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join("").normalize("NFC"), expected.map(g => g[0]).join("").normalize("NFC"), name);
    assert.equal(glyphs.length, expected.length, name);
    for (let i = 0; i < glyphs.length; i++) {
      const glyph = glyphs[i]!, ref = expected[i]!;
      assert.ok(Math.abs(glyph.fontSize - Number(ref[1])) < 0.001, `${name}/${i}: size`);
      assert.ok(Math.abs(glyph.matrix[4] - Number(ref[2])) < 0.15, `${name}/${i}: x`);
      assert.ok(Math.abs(glyph.baselineY - Number(ref[3])) < 0.03, `${name}/${i}: baseline`);
      assert.ok(Math.abs(glyph.advanceWidth - Number(ref[4])) < 0.025, `${name}/${i}: advance`);
    }
    assert.deepEqual(files.get("/input.docx"), original);
  }
});
