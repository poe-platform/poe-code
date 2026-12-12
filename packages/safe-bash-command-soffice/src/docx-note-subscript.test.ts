import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-note-subscript/metrics.json" with {type: "json"};

async function convert(input: Uint8Array, route: "command" | "file" | "sync" | "bytes") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Actual LibreOffice WASM PDFs: @matbee/libreoffice-converter 2.7.2,
// LibreOfficeDev 24.8.8.0.0. Compare script baselines within the note line.
for (const route of ["command", "file", "sync", "bytes"] as const) for (const expected of measurements)
it(`preserves DOCX ${expected.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-subscript/${expected.name}.docx`, import.meta.url)));
  const {glyphs} = await convert(input, route);
  const text = glyphs.map(g => g.unicode).join("");
  const start = text.lastIndexOf("Before"), note = glyphs.slice(start);
  assert.equal(note.map(g => g.unicode).join(""), expected.text);
  const label = expected.name.startsWith("footnote") ? "1" : "i";
  assert.equal(text.slice(0, start), `Before ${label}after.Second body paragraph.${label}`);
  const baseline = note[0]!.baselineY, target = note.find(g => g.unicode === "X")!, after = note.find(g => g.unicode === "A")!;
  for (const glyph of note.slice(0, expected.text.indexOf("Second"))) {
    const script = glyph.unicode === "X" || glyph.unicode === "Y";
    assert.equal(glyph.fontSize, script ? expected.size : 12);
    assert.ok(Math.abs(glyph.baselineY - baseline - (script ? expected.rise : 0)) < 0.01, `${glyph.unicode} relative baseline`);
    if (script) assert.equal(glyph.fontName, expected.font);
  }
  assert.ok(Math.abs(after.matrix[4]! - target.matrix[4]! - expected.afterAdvance) < 0.12, "advance uses the painted script size");
});

for (const kind of ["footnote", "endnote"]) for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`DOCX ${kind} subscript preserves source and existing output on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-subscript/${kind}-subscript-inherited.docx`, import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel DOCX note subscript");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"])
it(`DOCX ${kind} subscript preserves labels, anchoring and separator geometry (${route})`, async () => {
  const actual = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-note-subscript/${kind}-subscript-split.docx`, import.meta.url))), route);
  const control = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-note-subscript/${kind}-subscript-reset.docx`, import.meta.url))), route);
  assert.deepEqual(actual.paths, control.paths);
  const start = (display: typeof actual) => display.glyphs.map(g => g.unicode).join("").lastIndexOf("Before");
  assert.deepEqual(actual.glyphs.slice(0, start(actual)), control.glyphs.slice(0, start(control)), "body and note label stay anchored");
  assert.deepEqual(actual.glyphs.slice(-"Second paragraph".length).map(({unicode, matrix, fontSize}) => ({unicode, matrix, fontSize})), control.glyphs.slice(-"Second paragraph".length).map(({unicode, matrix, fontSize}) => ({unicode, matrix, fontSize})), "following note paragraph stays anchored");
});

// Recorded actual LibreOffice WASM 24.8.8 baselines for a 24pt Arial script
// between 12pt runs, followed by a separate note paragraph.
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"])
it(`preserves original font bounds around 24pt ${kind} subscript (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-subscript/${kind}-arial-24-subscript.docx`, import.meta.url)));
  const {glyphs} = await convert(input, route);
  const text = glyphs.map(g => g.unicode).join("");
  const note = glyphs.slice(text.lastIndexOf("Before"));
  assert.equal(note.map(g => g.unicode).join(""), "Before X AfterSecond paragraph");
  const baseline = kind === "footnote" ? 104.95 : 644;
  const nextBaseline = kind === "footnote" ? 74.55 : 613.6;
  for (const [index, glyph] of note.entries()) {
    const script = glyph.unicode === "X";
    assert.equal(glyph.fontSize, script ? 13.9 : 12);
    const expected = index >= "Before X After".length ? nextBaseline : baseline - (script ? 2.2 : 0);
    assert.ok(Math.abs(glyph.baselineY - expected) < 0.06, `${glyph.unicode} baseline ${glyph.baselineY}, expected ${expected}`);
  }
});
