import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const paragraph = (body: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p style="font-family:Arial;font-size:12pt;margin:0">${body}</p></body></html>`;

async function convert(html: string, route: "command" | "file" | "async" | "sync") {
  const input = new TextEncoder().encode(html), fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  await writeFuseFile(fs, "/input.html", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  let diagnostic = "";
  const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } };
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
    route === "file" ? await runSofficeFileCli(args, { filesystem: fs, stdout, stderr }) :
      await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.deepEqual(files.get("/input.html"), input);
  return PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
}

for (const [route, reference] of [["file", "command"], ["async", "sync"]] as const) {
  test(`preserves HTML strike through the ${route} wrapper`, async () => {
    const input = paragraph('Before <s>Strike<span style="text-decoration:none">Plain</span>Restored</s> ' +
      '<span style="text-decoration:underline line-through;color:red">Both</span> After');
    const actual = await convert(input, route), expected = await convert(input, reference);
    assert.equal(actual.pageCount, 1);
    assert.equal(expected.pageCount, 1);
    assert.deepEqual(actual.getPage(0).evaluateDisplayList(), expected.getPage(0).evaluateDisplayList());
  });
}

for (const route of ["command", "sync"] as const) {
  for (const [name, target] of [
    ["plain", "Target"], ["s", "<s>Target</s>"], ["strike", "<strike>Target</strike>"],
    ["CSS", '<span style="text-decoration:line-through">Target</span>'],
    ["underline control", '<span style="text-decoration:underline">Target</span>']
  ]) test(`HTML single strike matches the recorded WASM target (${name}, ${route})`, async () => {
    const pdf = await convert(paragraph(`Before ${target} after`), route), page = pdf.getPage(0);
    const display = page.evaluateDisplayList(), paths = display.paths.filter(path => path.strokeColor);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Before Target after");
    if (name === "plain" || name === "underline control") {
      assert.ok(paths.every(path => path.segments[0]!.kind === "move" && path.segments[0]!.y < display.glyphs[0]!.baselineY));
      return;
    }
    assert.equal(paths.length, 1, "only Target has a single stroke");
    const path = paths[0]!, [start, end] = path.segments;
    assert.equal(start!.kind, "move"); assert.equal(end!.kind, "line");
    if (start!.kind !== "move" || end!.kind !== "line") return;
    // Recorded @matbee/libreoffice-converter 2.7.2 WASM: x=95.5..130.1,
    // top-down y=36.50, baseline=39.60, width=0.60pt at Arial 12pt.
    assert.ok(Math.abs(start!.x - 95.5) < 0.5, `start ${start!.x}`);
    assert.ok(Math.abs(end!.x - 130.1) < 0.5, `end ${end!.x}`);
    assert.ok(Math.abs(page.height - start!.y - 36.5) < 0.05, `top-down y ${page.height - start!.y}`);
    assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.001);
    const glyphs = display.glyphs.slice(7, 13);
    assert.ok(Math.abs(start!.x - (glyphs[0]!.matrix[4] - 0.1)) < 0.001);
    assert.ok(Math.abs(end!.x - (glyphs.at(-1)!.matrix[4] - 0.1) - glyphs.at(-1)!.advanceWidth) < 0.001);
  });

  test(`HTML strike restores nested scopes and covers wrapped words and spaces (${route})`, async () => {
    const pdf = await convert(paragraph('Plain <s>A<span>B</span><span style="text-decoration:none">C</span>D</s> E ' +
      '<span style="text-decoration:underline line-through;color:#f00">FG</span> H <u>I<s>J</s>K</u> ' +
      '<s>' + 'Target words '.repeat(12) + '</s> End'), route);
    const display = pdf.getPage(0).evaluateDisplayList();
    const expected = [["Plain", false], ["AB", true], ["C", false], ["D", true], ["E", false], ["FG", true], ["HI", false], ["J", true], ["K", false], ["Targetwords".repeat(12), true], ["End", false]] as const;
    const glyphs = display.glyphs.filter(glyph => glyph.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(([text]) => text).join(""));
    const flags = expected.flatMap(([text, strike]) => Array.from(text, () => strike));
    for (const [index, glyph] of glyphs.entries()) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strikes = display.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle &&
          Math.abs(start.y - glyph.baselineY - 3.1) < 0.05;
      });
      assert.equal(strikes.length, Number(flags[index]), `strike at ${index}: ${glyph.unicode}`);
    }
    assert.ok(new Set(glyphs.map(glyph => glyph.baselineY)).size > 1, "struck text wraps");
    for (const glyph of display.glyphs.filter(g => g.unicode === " ")) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const covering = display.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && Math.abs(start.y - glyph.baselineY - 3.1) < 0.05;
      });
      if (covering.length) assert.equal(covering[0]!.strokeWidth, 0.6);
    }
  });
}

test("HTML strike ranges survive normalization, entities, list markers and heading defaults", () => {
  const blocks = parseHtmlBlocks('<ol><li> Plain <s> A&amp;B <span>C</span><br> D </s> End </li></ol><h1>Plain<s>Strike</s>End</h1>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Plain A&B C\nD End", "PlainStrikeEnd"]);
  assert.deepEqual(blocks.map(block => block.styles?.filter(style => style.strike).map(style => block.text!.slice(style.start, style.end))), [["A&B C\nD "], ["Strike"]]);
});

test("HTML strike uses parsed CSS identifiers, validity and importance", () => {
  for (const style of [
    'text-decoration:line-through', 'TEXT-DECORATION: /* comment */ LINE-THROUGH',
    'text-decoration:line-through !important; text-decoration:none',
    'text-decoration:none !important; text-decoration:line-through !important',
    'text-decoration:line-through; text-decoration:broken',
    'text-decoration:line-through; text-decoration:none extra',
    'text-decoration:underline line-through', 'text-decoration:line\\2d through'
  ]) {
    const [block] = parseHtmlBlocks(`<p>Before<span style="${style}">Target</span>After</p>`);
    assert.deepEqual(block!.styles?.filter(run => run.strike).map(run => block!.text!.slice(run.start, run.end)), ["Target"], style);
  }
  const [block] = parseHtmlBlocks('<p><s>A<span style="text-decoration:none">B</span>C</s>D<span style="text-decoration:underline">E</span><strike style="text-decoration:none">F</strike></p>');
  assert.deepEqual(block!.styles?.filter(run => run.strike).map(run => block!.text!.slice(run.start, run.end)), ["A", "C"]);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`struck HTML preserves source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode(paragraph('Before <s>Target</s> after')), previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.pdf", previous);
  const reason = new Error("cancel struck HTML PDF");
  const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
  await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write() { if (failure === "cancel") controller.abort(reason); } }, stderr: { async write() {} } }),
  error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
