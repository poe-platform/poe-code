import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

async function convert(html: string) {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

test("HTML paragraph background matches the recorded Writer WASM line area without moving text", async () => {
  // @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0:
  // yellow rectangle x56.65..583.65, top28.35..42.15; After is unfilled.
  const html = (style: string) => '<!DOCTYPE html><html><head><meta charset="utf-8"></head>' +
    `<body style="font-family:Arial;font-size:12pt"><p style="${style}">MARKER</p><p>After</p></body></html>`;
  const control = await convert(html("")), actual = await convert(html("background-color:#ffff00"));
  const page = actual.getPage(0), display = page.evaluateDisplayList();
  assert.deepEqual(display.glyphs, control.getPage(0).evaluateDisplayList().glyphs);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "MARKERAfter");
  assert.equal(display.paths.length, 1);
  const fill = display.paths[0]!;
  assert.deepEqual(fill.fillColor, {r: 1, g: 1, b: 0});
  const rect = fill.segments[0]!;
  assert.equal(rect.kind, "rect");
  if (rect.kind !== "rect") return;
  for (const [value, expected] of [[rect.x, 56.65], [rect.x + rect.width, 583.65],
    [page.height - rect.y - rect.height, 28.35], [page.height - rect.y, 42.15]]) {
    assert.ok(Math.abs(value! - expected!) < 0.06, `${value} != ${expected}`);
  }
  const firstPaint = display.operations!.find(op => op.kind === "path" || op.kind === "glyph");
  assert.equal(firstPaint?.kind, "path", "background is painted behind the text");
});

for (const lineHeight of ["", "line-height:72pt;"]) test(`HTML multiline backgrounds respect margins and wrapping (${lineHeight || "default leading"})`, async () => {
  const text = 'Alpha<br>Beta<br>' + 'Wrapped words '.repeat(10) + '<br>Line'.repeat(lineHeight ? 12 : 3);
  const html = (fill: string) => `<p style="margin:6pt 24pt 12pt 36pt;text-indent:18pt;${lineHeight}${fill}">${text}</p><p>After</p>`;
  const actual = await convert(html("background-color:yellow")), control = await convert(html(""));
  assert.equal(actual.pageCount > 1, !!lineHeight);
  assert.equal(actual.pageCount, control.pageCount);
  for (let i = 0; i < actual.pageCount; i++) {
    const display = actual.getPage(i).evaluateDisplayList();
    assert.deepEqual(display.glyphs, control.getPage(i).evaluateDisplayList().glyphs);
    const baselines = [...new Set(display.glyphs.map(g => g.baselineY))];
    assert.equal(display.paths.length, baselines.length - (i === actual.pageCount - 1 ? 1 : 0));
    for (const fill of display.paths) {
      const rect = fill.segments[0]!;
      assert.deepEqual(fill.fillColor, {r: 1, g: 1, b: 0});
      assert.equal(rect.kind, "rect");
      if (rect.kind !== "rect") continue;
      assert.ok(Math.abs(rect.x - 92.7) < 0.01);
      assert.ok(Math.abs(rect.x + rect.width - 559.65) < 0.01);
      assert.ok(rect.y >= 28.35 && rect.y + rect.height <= actual.getPage(i).height - 28.35);
      const line = display.glyphs.filter(g => g.baselineY >= rect.y && g.baselineY < rect.y + rect.height);
      assert.ok(line.length);
      assert.ok(!line.map(g => g.unicode).join("").includes("After"));
    }
  }
});

test("HTML paragraph fills honor CSS colors, precedence, transparent resets and inline scope", async () => {
  for (const [style, fill] of [
    ["background-color:#ff0", "ffff00"],
    ["BACKGROUND-COLOR: /*comment*/ yellow", "ffff00"],
    ["background-color:rgb(255,255,0)", "ffff00"],
    ["background-color:yellow!important;background-color:transparent", "ffff00"],
    ["background-color:yellow;background-color:invalid!important", "ffff00"],
    ["background-color:yellow;background-color:#12345", "ffff00"],
    ["background-color:yellow;background-color:transparent", undefined],
    ["background-color:transparent!important;background-color:yellow", undefined],
    ["background-color:yellow!important;background-color:transparent!important", undefined],
  ] as const) {
    assert.equal(parseHtmlBlocks(`<p style="${style}">A</p>`)[0]!.paragraphFill, fill, style);
  }
  const html = '<p style="background-color:yellow;background-color:transparent">Reset</p>' +
    '<p><span style="background-color:yellow">Inline</span></p><p>After</p>';
  const display = (await convert(html)).getPage(0).evaluateDisplayList();
  assert.equal(display.paths.length, 1, "only the inline span paints a character background");
  const inline = display.paths[0]!.segments[0]!;
  assert.equal(inline.kind, "rect");
  if (inline.kind === "rect") assert.ok(inline.width < 50, "inline paint stays within its text range");
  const blocks = parseHtmlBlocks('<p style="background-color:yellow">A<span style="background-color:transparent">B</span>C</p><p>D</p>');
  assert.deepEqual(blocks.map(b => b.paragraphFill), ["ffff00", undefined]);
  for (const style of ["margin-right:24pt!important;margin:0", "margin:0 24pt", "margin:0;margin-right:24pt"]) {
    assert.equal(parseHtmlBlocks(`<p style="${style};text-indent:18pt">A</p>`)[0]!.indent?.right, 24, style);
  }
});
