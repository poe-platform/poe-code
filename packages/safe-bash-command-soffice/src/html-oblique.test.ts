import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-oblique-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Each oblique/italic pair has identical
// glyph postures and 72/144dpi pixels in direct PDF and ODT reread. This checks
// posture and text, not whole-page own/reference layout parity.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
async function check(output: Uint8Array, format: "pdf" | "odt", sample: typeof cases[number]) {
  if (format === "odt") {
    const files = new Map([["/reread.odt", output]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/reread.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/reread.pdf")!;
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.getPageCount(), 1);
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => ({
    text: glyph.unicode, bold: glyph.fontName.includes("Bold"), italic: glyph.fontName.includes("Italic") || glyph.fontName.includes("Oblique")
  })), sample.runs.flatMap(run => [...run.text].map(text => ({text, bold: run.bold, italic: run.italic}))));
}

// Run the recorded matrix once per renderer; the API wrappers share the importer.
for (const sample of cases) for (const format of ["pdf", "odt"] as const) test(`HTML oblique: ${sample.name} -> ${format}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", format, "/input.html"];
  const result = format === "odt" ? await runSofficeCli(args, files) : runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get(`/input.${format}`)!;
  await check(output, format, sample);
  const control = new Map([["/input.html", encode(sample.italicHtml)]]);
  assert.equal((format === "odt" ? await runSofficeCli(args, control) : runSofficeCliSync(args, control)).exitCode, 0);
  // The independent italic control also checks layout and unrelated properties.
  assert.deepEqual(output, control.get(`/input.${format}`));
  assert.deepEqual(input, original);
  assert.deepEqual(files.get("/input.html"), original);
});

for (const route of ["command", "file", "async"] as const) test(`HTML oblique through ${route}`, async () => {
  const sample = cases.find(c => c.name === "nested-reset")!, input = encode(sample.html), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  const format = route === "file" ? "odt" : "pdf", args = ["--convert-to", format, "/input.html"];
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    await check(route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`), format, sample);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
  } finally {await fs.destroy();}
});

test("oblique follows existing scoped posture and declaration rules", () => {
  const blocks = parseHtmlBlocks('<style>.slant {font-style:OBLIQUE;color:red} p.reset {font-style:oblique;font-style:normal} ' +
    '.last {font-style:normal!important;font-style:oblique;font-style:invalid}</style>' +
    '<p class="slant">Slant <span style="font-style:normal">Normal</span></p>' +
    '<p class="reset">Normal</p><p class="last">Slant</p>' +
    '<p style="font-style:oblique!important;font-style:normal">Slant</p>' +
    '<p style="font-style:normal;font-style:OBLIQUE;font-style:invalid">Slant</p>');
  assert.deepEqual(blocks.map(block => block.styles?.map(style => [block.text!.slice(style.start, style.end), style.italic, style.color])), [
    [["Slant ", true, "ff0000"], ["Normal", false, "ff0000"]], [["Normal", false, undefined]],
    [["Slant", true, undefined]], [["Slant", true, undefined]], [["Slant", true, undefined]]
  ]);
  for (const declaration of ["font-weight:oblique", "font-style:oblique 10deg"]) {
    const [block] = parseHtmlBlocks(`<style>.invalid {${declaration}}</style><p class="invalid" style="${declaration}">Plain</p>`);
    assert.equal(block!.styles![0]!.italic, false);
    assert.equal(block!.styles![0]!.bold, false);
  }
});
