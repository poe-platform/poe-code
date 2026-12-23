import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-class-background-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. All eight reference class/inline
// pairs have identical pixels at 72/144 DPI. Assert character fill scope here;
// existing fallback fonts and whole-page geometry are not reference comparisons.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

async function convert(html: string, route: "sync" | "file" | "async" | "command") {
  const input = encode(html), original = input.slice(), files = new Map([["/input.html", input]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
      route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    if (route === "sync" || route === "async") {
      assert.deepEqual([...files.keys()].sort(), ["/input.html", "/output/input.pdf"]);
      return files.get("/output/input.pdf")!;
    }
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.pdf"]);
    return await readFuseFile(fs, "/output/input.pdf");
  } finally {await fs.destroy();}
}

// Sync and file have separate PDF renderers; the other APIs wrap these paths.
for (const route of ["sync", "file", "async", "command"] as const) {
  for (const sample of route === "sync" || route === "file" ? cases : [cases.find(c => c.name === "class-clear")!]) {
    test(`HTML class background: ${sample.name} (${route})`, async () => {
      const output = await convert(sample.html, route), pdf = PdfDocument.load(output);
      assert.equal(pdf.getPageCount(), 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.deepEqual(display.glyphs.map(glyph => {
        const x = glyph.matrix[4] + glyph.advanceWidth / 2;
        const fills = display.paths.filter(path => path.fillColor && path.segments.some(s => s.kind === "rect" &&
          x > s.x && x < s.x + s.width && glyph.baselineY > s.y && glyph.baselineY < s.y + s.height));
        assert.ok(fills.length <= 1, "each glyph has at most one background");
        const color = fills[0]?.fillColor;
        return {text: glyph.unicode, fill: color ? Math.round(color.r * 255) * 65536 + Math.round(color.g * 255) * 256 + Math.round(color.b * 255) : null};
      }), sample.runs.flatMap(run => [...run.text].map(text => ({text, fill: run.fill}))));
      assert.deepEqual(output, await convert(sample.inlineHtml, route), "class and inline preserve identical text, fonts, color and layout");
    });
  }
}

test("class backgrounds retain valid declarations, clear overrides and unrelated styling", () => {
  const [block] = parseHtmlBlocks('<style>.mark {color:red;font-weight:bold;font-style:italic;font-family:Arial;text-decoration:underline;background-color:yellow} ' +
    '.clear {background-color:TRANSPARENT;background-color:invalid} ' +
    '.last {background-color:yellow!important;background-color:#c02030;background-color:invalid} ' +
    '.rgb {BACKGROUND-COLOR:rgb(0,255,255);background-color:red blue}</style>' +
    '<p><span class="mark">A<span class="clear">B</span>C<span style="background-color:transparent">D</span>' +
    '<span class="last">E</span><span class="rgb">F</span>G</span></p>');
  assert.equal(block!.text, "ABCDEFG");
  assert.deepEqual(block!.styles!.map(s => [block!.text!.slice(s.start, s.end), s.highlight]),
    [["A", "ffff00"], ["B", false], ["C", "ffff00"], ["D", false], ["E", "c02030"], ["F", "00ffff"], ["G", "ffff00"]]);
  assert.ok(block!.styles!.every(s => s.color === "ff0000" && s.bold && s.italic && s.fontFamily === "Arial" && s.underline === 1));
});

test("class backgrounds preserve selector boundaries and ignore shorthand and external resources", () => {
  for (const selector of ["#mark", "body", ".mark span", "span.mark", ".mark.other", ".mark:hover"]) {
    const [block] = parseHtmlBlocks(`<style>${selector} {background-color:yellow}</style><p><span id="mark" class="mark">Plain</span></p>`);
    assert.ok(block!.styles!.every(s => !s.highlight), selector);
  }
  for (const className of ["Mark", "other mark", "absent"]) {
    const [block] = parseHtmlBlocks(`<style>.mark {background-color:yellow}</style><p><span class="${className}">Plain</span></p>`);
    assert.ok(block!.styles!.every(s => !s.highlight), className);
  }
  const [block] = parseHtmlBlocks('<link rel="stylesheet" href="https://example.com/style.css">' +
    '<style>@import "https://example.com/style.css"; @media all {.mark {background-color:yellow}} ' +
    '.mark {background:yellow;background-image:url(https://example.com/fill.png)}</style><p><span class="mark">Plain</span></p>');
  assert.ok(block!.styles!.every(s => !s.highlight));
});
