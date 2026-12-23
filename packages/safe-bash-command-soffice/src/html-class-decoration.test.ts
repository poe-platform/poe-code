import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import {odtPdfBlocks} from "./odt-blocks.js";
import cases from "./html-class-decoration-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Class/inline reference pairs have
// identical glyph decoration maps and 72/144dpi pixels in PDF and ODT rereads.
// This does not assert whole-page own/reference pixel parity. Explanatory source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: svxcss1.cxx
// ParseCSS1_text_decoration; htmlcss1.cxx ParseStyleOptions (not exact-build provenance).
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function check(output: Uint8Array, format: "pdf" | "odt", sample: typeof cases[number]) {
  const expected = sample.runs.flatMap(run => [...run.text].map(text => ({text, underline: run.underline, strike: run.strike})));
  if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.getPageCount(), 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(display.glyphs.map(glyph => {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const lines = display.paths.flatMap(path => {
        const [start, end] = path.segments;
        return path.strokeColor && start?.kind === "move" && end?.kind === "line" &&
          start.x < middle && end.x > middle && start.y === end.y ? [start.y - glyph.baselineY] : [];
      });
      return {text: glyph.unicode, underline: lines.some(y => y < 0), strike: lines.some(y => y > 0)};
    }), expected);
  } else {
    const parts = readZipArchiveEntries(output);
    const blocks = odtPdfBlocks(parts.get("content.xml")!, parts);
    assert.deepEqual(blocks.flatMap(block => [...block.text!].map((text, offset) => {
      const style = block.styles?.find(style => style.start <= offset && offset < style.end);
      return {text, underline: !!style?.underline, strike: !!style?.strike};
    })), expected);
  }
}

// Each output implementation runs the recorded matrix once; wrappers share the importer.
for (const sample of cases) for (const format of ["pdf", "odt"] as const) test(`HTML class decoration: ${sample.name} -> ${format}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", format, "/input.html"];
  const result = format === "odt" ? await runSofficeCli(args, files) : runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get(`/input.${format}`)!;
  check(output, format, sample);
  const control = new Map([["/input.html", encode(sample.inlineHtml)]]);
  assert.equal((format === "odt" ? await runSofficeCli(args, control) : runSofficeCliSync(args, control)).exitCode, 0);
  assert.deepEqual(output, control.get(`/input.${format}`), "class and inline retain identical layout and unrelated properties");
  assert.deepEqual(input, original);
});

for (const route of ["command", "file", "async"] as const) test(`HTML class decoration through ${route}`, async () => {
  const sample = cases.find(c => c.name === "combined-class-clear")!, input = encode(sample.html), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  const format = route === "file" ? "odt" : "pdf", args = ["--convert-to", format, "/input.html"];
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    check(route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`), format, sample);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(e => "/" + new TextDecoder().decode(e.name)).sort(), ["/input.html", `/input.${format}`].sort());
  } finally {await fs.destroy();}
});

test("class decoration keeps independent flags, declaration order and unrelated properties", () => {
  const [block] = parseHtmlBlocks('<style>.mark {color:red;font-weight:bold;font-style:italic;text-decoration:underline} ' +
    'p.mark {text-decoration:line-through} .clear {text-decoration:none} .last {text-decoration:underline!important;text-decoration:none;text-decoration:invalid} ' +
    '.valid {text-decoration:UNDERLINE line\\2d through;text-decoration:none extra}</style>' +
    '<p class="mark">A<span class="clear">B</span>C<span style="text-decoration:none">D</span>E' +
    '<span class="last">F</span><span class="valid">G</span></p>');
  assert.equal(block!.text, "ABCDEFG");
  assert.deepEqual(block!.styles!.map(s => [block!.text!.slice(s.start, s.end), !!s.underline, !!s.strike, s.color, s.bold, s.italic]),
    [..."ABCDEFG"].map(text => [text, "ACEG".includes(text), "ACEG".includes(text), "ff0000", true, true]));
});

test("class decoration keeps selector and property boundaries", () => {
  for (const selector of ["#mark", "body", ".mark span", "span.mark", ".mark.other", ".mark:hover"]) {
    const [block] = parseHtmlBlocks(`<style>${selector} {text-decoration:underline line-through}</style><p id="mark" class="mark"><span class="mark">Plain</span></p>`);
    assert.ok(block!.styles!.every(s => !s.underline && !s.strike), selector);
  }
  const [block] = parseHtmlBlocks('<link rel="stylesheet" href="https://example.com/style.css">' +
    '<style>@import "https://example.com/style.css"; @media all {.mark {text-decoration:underline}} ' +
    '.mark {text-decoration:overline blink;font-size:99pt;color:red blue}</style><p class="mark">Plain</p>');
  assert.deepEqual(block!.styles!.map(s => [s.underline, s.strike, s.overline, s.size, s.color]), [[undefined, undefined, undefined, 12, undefined]]);
});

test("class decoration reaches the existing DOCX serializer", () => {
  for (const name of ["combined-p", "combined-nested-reset", "combined-class-clear"]) {
    const sample = cases.find(c => c.name === name)!;
    const files = new Map([["/input.html", encode(sample.html)]]), control = new Map([["/input.html", encode(sample.inlineHtml)]]);
    const args = ["--convert-to", "docx", "/input.html"];
    assert.equal(runSofficeCliSync(args, files).exitCode, 0);
    assert.equal(runSofficeCliSync(args, control).exitCode, 0);
    assert.deepEqual(files.get("/input.docx"), control.get("/input.docx"));
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`class decoration preserves source and output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel class decoration");
  const input = encode(cases.find(c => c.name === "combined-class-clear")!.html), original = input.slice(), previous = encode("previous PDF");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
