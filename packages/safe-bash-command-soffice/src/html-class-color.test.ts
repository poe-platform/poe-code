import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import cases from "./fixtures/html-class-color.json" with { type: "json" };
import elementCases from "./fixtures/html-element-class-color.json" with { type: "json" };
import { parseHtmlBlocks } from "./html.js";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const html = '<!DOCTYPE html><html><head><style>.red { color:#ff0000 }</style></head>' +
  '<body><p class="red">MARKER</p><p>After</p></body></html>';
// Recorded with @matbee/libreoffice-converter@2.7.2 (LibreOffice WASM 24.8.8).
const runs = [{text: "MARKER", color: [255, 0, 0]}, {text: "After", color: [0, 0, 0]}];

for (const mode of ["command", "file", "async", "sync"] as const) for (const fixture of [{name: "reported marker", html, runs}, ...cases, ...elementCases]) {
  test(`HTML class colors preserve PDF paint and source bytes: ${fixture.name} (${mode})`, async () => {
    const input = new TextEncoder().encode(fixture.html);
    const files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.html", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
      const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } };
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) :
        mode === "file" ? await runSofficeFileCli(args, { filesystem: fs, stdout, stderr }) :
        await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      assert.deepEqual(files.get("/input.html"), input);
      const pdf = PdfDocument.load(mode === "command" || mode === "file" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
      assert.deepEqual(glyphs.map(glyph => [glyph.unicode, [glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255))]),
        fixture.runs.flatMap(({text, color}) => Array.from(text).filter(char => char.trim()).map(char => [char, color])));
    } finally { await fs.destroy(); }
  });
}

test("class rules ignore other properties, complex selectors, nested rules and external resources", () => {
  const [block] = parseHtmlBlocks('<link rel="stylesheet" href="https://example.com/colors.css">' +
    '<style>@import "https://example.com/more.css"; .red {color:red; font-size:99pt} ' +
    'p.red:hover {color:blue} p.red.other {color:blue} .red span {color:blue} @media all {.red {color:blue}}</style>' +
    '<p class="red">Red <span>inherited</span></p>');
  assert.deepEqual(block?.styles?.map(style => [style.color, style.size]), [["ff0000", 12]]);
});

for (const tag of ["p", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "blockquote", "address", "dt", "dd", "em", "strong", "code", "tt", "cite", "dfn", "var", "kbd", "samp"]) test(`${tag} class colors retain separated rules, decoded names and exact class matching`, () => {
  for (const rules of [`${tag.toUpperCase()}.red {color:lime} .red {color:red}`, `.red {color:red} ${tag.toUpperCase()}.red {color:lime}`]) {
    const blocks = parseHtmlBlocks(`<style>${rules}</style><${tag} class="red">Green</${tag}><div class="red">Red</div>`);
    assert.deepEqual(blocks.map(block => block.styles?.[0]?.color), ["00ff00", "ff0000"]);
  }
  const blocks = parseHtmlBlocks(String.raw`<style>${tag}.r\65 d {color:red;color:lime!important;color:blue;color:broken}</style>` +
    `<div><${tag} class="red">Blue</${tag}></div><div><${tag} class="Red">Case</${tag}></div>` +
    `<div><${tag} class="other red">Tokens</${tag}></div><div><${tag}>Absent</${tag}></div>` +
    `<div><${tag} class="red" style="color:red">Inline</${tag}></div>`);
  const defaultColor = ["h1", "h2", "h3", "h4", "h5", "h6"].includes(tag) ? "000000" : undefined;
  assert.deepEqual(blocks.map(block => block.styles?.[0]?.color), ["0000ff", defaultColor, defaultColor, defaultColor, "ff0000"]);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) {
  test(`class-colored HTML preserves source and previous output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new TextEncoder().encode('<style>p.red{color:red}</style><p class="red">MARKER</p>');
    const previous = new TextEncoder().encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.html", input);
      await writeFuseFile(fs, "/input.pdf", previous);
      const reason = new Error("cancel HTML PDF");
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: input.length - 1} :
        failure === "output limit" ? {maxOutputBytes: 1} : {}});
      await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() { if (failure === "cancel") controller.abort(reason); }}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally { await fs.destroy(); }
  });
}
