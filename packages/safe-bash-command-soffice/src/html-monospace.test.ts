import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-monospace-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Generic monospace matches its
// DejaVu Sans Mono control at 72/144 DPI; Courier has independent metrics.
const encode = (text: string) => new TextEncoder().encode(text);
const args = ["--headless", "--convert-to", "pdf", "/input.html"];
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function check(bytes: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  const lines = new Map<number, string>();
  for (const glyph of glyphs) {
    lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
    const font = glyph.fontName === "Times-Roman" ? "LiberationSerif" : glyph.fontName;
    assert.equal(font, sample.font);
    assert.equal(glyph.fontSize, 12);
    if (sample.advance !== null) assert.ok(Math.abs(glyph.advanceWidth - sample.advance) < 0.00001,
      `${glyph.unicode}: advance ${glyph.advanceWidth}, expected ${sample.advance}`);
  }
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), sample.lines);
  assert.deepEqual([...lines.keys()].map(y => Math.round((page.height - y) * 100) / 100), sample.baselines);
}

for (const sample of cases) test(`HTML monospace recorded font and wrapping: ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.pdf")!, sample);
  assert.deepEqual(input, original);
});

for (const route of ["command", "file", "async"] as const) test(`HTML monospace wrap boundary through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === "mono-wrap")!;
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    check(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"), sample);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
  } finally {await fs.destroy();}
});

for (const [markup, font] of [["<b>M</b>", "DejaVuSansMono-Bold"], ["<i>M</i>", "DejaVuSansMono-Oblique"], ["<b><i>M</i></b>", "DejaVuSansMono-BoldOblique"]])
test(`HTML monospace retains emphasis with ${font}`, () => {
  const files = new Map([["/input.html", encode(`<p style="font-family:monospace">${markup}</p>`)]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyph = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs[0]!;
  assert.equal(glyph.fontName, font);
  assert.ok(glyph.outline?.segments.length, "embed the actual face's outlines");
});

for (const failure of ["output limit", "cancel"] as const) test(`HTML monospace preserves source and existing output on ${failure}`, async () => {
  const input = encode(cases.find(sample => sample.name === "mono-wrap")!.html);
  const fs = createMemoryFuseFileSystem(), saved = encode("previous PDF"), controller = new AbortController();
  const cancelled = new Error("cancel monospace publication"), scratch = new Set<unknown>();
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs);
  fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); return entry;};
  fs.release = async (...args) => {scratch.delete(args[1]); return release(...args);};
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(cancelled);}}, stderr: {async write() {}}
    }), failure === "output limit" ? /limit/i : (error: unknown) => error === cancelled);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  } finally {await fs.destroy();}
});

test("HTML class monospace and fallback lists select the same face as inline CSS", () => {
  const sample = cases.find(sample => sample.name === "mono-wrap")!;
  const inline = new Map([["/input.html", encode(sample.html)]]);
  const classes = new Map([["/input.html", encode(sample.html.replace('<p style="font-family:monospace">',
    '<style>.mono {font-family:Missing, monospace}</style><p class="mono">'))]]);
  assert.equal(runSofficeCliSync(args, inline).exitCode, 0);
  assert.equal(runSofficeCliSync(args, classes).exitCode, 0);
  assert.deepEqual(classes.get("/input.pdf"), inline.get("/input.pdf"));
});
