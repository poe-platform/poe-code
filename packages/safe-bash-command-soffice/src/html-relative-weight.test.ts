import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-relative-weight-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Each relative/explicit pair has identical
// glyph weights and 72/144dpi pixels in direct PDF and ODT reread. This checks
// weight and text, not whole-page own/reference layout parity.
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
for (const sample of cases) for (const format of ["pdf", "odt"] as const) test(`HTML relative weight: ${sample.name} -> ${format}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", format, "/input.html"];
  const result = format === "odt" ? await runSofficeCli(args, files) : runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get(`/input.${format}`)!;
  await check(output, format, sample);
  const control = new Map([["/input.html", encode(sample.keywordHtml)]]);
  assert.equal((format === "odt" ? await runSofficeCli(args, control) : runSofficeCliSync(args, control)).exitCode, 0);
  // The independent bold/normal control also checks layout and unrelated properties.
  assert.deepEqual(output, control.get(`/input.${format}`));
  assert.deepEqual(input, original);
  assert.deepEqual(files.get("/input.html"), original);
});

for (const route of ["command", "file", "async"] as const) test(`HTML relative weight through ${route}`, async () => {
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

test("relative weights preserve unrelated properties, nested resets and declaration precedence", () => {
  const [block] = parseHtmlBlocks('<p><i style="color:red;font-weight:BOLDER!important;font-weight:lighter">A' +
    '<span style="font-weight:LIGHTER;font-weight:invalid">B<span style="font-weight:bolder">C</span>D</span>E</i>' +
    '<b style="font-weight:lighter">F</b><span style="font-weight:lighter;font-weight:bolder;font-style:bolder">G</span></p>');
  assert.equal(block!.text, "ABCDEFG");
  assert.deepEqual(block!.styles!.map(style => [block!.text!.slice(style.start, style.end), style.bold, style.italic, style.color]), [
    ["A", true, true, "ff0000"], ["B", false, true, "ff0000"], ["C", true, true, "ff0000"],
    ["D", false, true, "ff0000"], ["E", true, true, "ff0000"], ["F", false, false, undefined], ["G", true, false, undefined]
  ]);
  for (const declaration of ["font-weight:bolder lighter", "font-weight:lightest", "font-weight:oblique", "font-style:bolder", "font-style:lighter"]) {
    const [block] = parseHtmlBlocks(`<p><b><i style="${declaration}">A</i></b></p>`);
    assert.equal(block!.styles![0]!.bold, true, declaration);
    assert.equal(block!.styles![0]!.italic, true, declaration);
  }
});

test("relative weights retain table structure, Unicode and escaped text", () => {
  const html = '<p>Before</p><table><tr><td style="font-weight:bolder">A &amp; <span style="font-weight:lighter">é😀</span> Z</td><td>plain</td></tr><tr><td></td><td>after</td></tr></table><p>End</p>';
  const blocks = parseHtmlBlocks(html);
  assert.deepEqual(blocks.map(block => block.kind), ["paragraph", "table", "paragraph"]);
  assert.deepEqual(blocks, parseHtmlBlocks('<p>Before</p><table><tr><td style="font-weight:bold">A &amp; <span style="font-weight:normal">é😀</span> Z</td><td>plain</td></tr><tr><td></td><td>after</td></tr></table><p>End</p>'));
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`keeps relative weight output atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel weight conversion"), handles = new Set<unknown>();
  const input = encode(cases.find(c => c.name === "nested-reset")!.html), previous = encode("previous PDF");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.html", input); await writeFuseFile(backing, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.html"], {
      filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: sinks.stderr, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.html"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await backing.destroy();}
});
