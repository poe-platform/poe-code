import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "", size = 18, family = "Arial", color = "000000") =>
  `<a:r><a:rPr sz="${size * 100}" ${properties}><a:latin typeface="${family}"/><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r>`;
const deck = (paragraph: string, width = 288) => createStoredZipArchive({
  "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
  "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="${width * 12700}" cy="5080000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" wrap="square"/><a:p>${paragraph}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
});
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.pptx"];
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function near(actual: number, expected: number, tolerance = 0.002) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
function struckText(display: Awaited<ReturnType<typeof convert>>) {
  return display.glyphs.filter(g => g.unicode.trim()).map(g => {
    const middle = g.matrix[4] + g.advanceWidth / 2;
    const strikes = display.paths.filter(path => {
      const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
      return points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle &&
        points.every(p => p.y > g.baselineY + g.fontSize * 0.1 && p.y < g.baselineY + g.fontSize * 0.4);
    });
    return [g.unicode, strikes.length];
  });
}
for (const route of ["command", "file"] as const) {
  it(`paints only Target in the supplied PPTX and preserves plain glyphs (${route})`, async () => {
    const struck = await convert(new Uint8Array(await readFile(new URL("./fixtures/pptx-run-strike.pptx", import.meta.url))), route);
    const plain = await convert(new Uint8Array(await readFile(new URL("./fixtures/pptx-run-plain.pptx", import.meta.url))), route);
    assert.deepEqual(struck.glyphs, plain.glyphs);
    assert.equal(struck.glyphs.map(g => g.unicode).join(""), "Before Target After");
    assert.equal(plain.paths.length, 0);
    assert.equal(struck.paths.length, 1);
    const path = struck.paths[0]!, points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
    near(points[0]!.x, struck.glyphs[7]!.matrix[4]);
    near(points[1]!.x, struck.glyphs[13]!.matrix[4]);
    // LibreOffice WASM 24.8.8: 0.992pt stroke, 4.706pt above the 18pt baseline.
    near(path.strokeWidth, 0.992, 0.15);
    for (const point of points) near(point.y - struck.glyphs[7]!.baselineY, 4.706, 0.15);
  });

  it(`inherits paragraph strike, resets noStrike, and does not leak run strike (${route})`, async () => {
    const cases = [["Inherited ", "", 1], ["Reset ", 'strike="noStrike"', 0], ["Again", "", 1]] as const;
    const display = await convert(deck('<a:pPr><a:defRPr strike="sngStrike"/></a:pPr>' + cases.map(([text, props]) => run(text, props)).join("")), route);
    assert.deepEqual(struckText(display), cases.flatMap(([text, , count]) => Array.from(text).filter(c => c.trim()).map(c => [c, count])));
    const direct = await convert(deck(run("Before ") + run("Target", 'strike="sngStrike"') + run(" After", 'strike="noStrike"') + run(" Plain")), route);
    assert.deepEqual(struckText(direct), ([["Before", 0], ["Target", 1], ["AfterPlain", 0]] as const).flatMap(([text, count]) => Array.from(text).map(c => [c, count])));
  });

  it(`keeps strike inside a word and composes with underline (${route})`, async () => {
    const display = await convert(deck(run("Be") + run("fore", 'strike="sngStrike" u="sng"') + run("After")), route);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "BeforeAfter");
    assert.deepEqual(struckText(display), ([["Be", 0], ["fore", 1], ["After", 0]] as const).flatMap(([text, count]) => Array.from(text).map(c => [c, count])));
    assert.equal(display.paths.length, 2);
    for (const path of display.paths) {
      const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
      near(points[0]!.x, display.glyphs[2]!.matrix[4]);
      near(points[1]!.x, display.glyphs[6]!.matrix[4]);
    }
  });

  for (const [family, position, thickness] of [["Arial", 530, 102], ["Calibri", 512, 134]] as const)
  for (const size of [12, 24]) it(`preserves ${family} ${size}pt styled wrapping, kerning and strike color (${route})`, async () => {
    const content = (strike: string) => run("Before ", "", size, family)
      + run("café AV Target words wrapped", `b="1" i="1" ${strike}`, size, family, "FF0000") + run(" After", "", size, family);
    const display = await convert(deck(content('strike="sngStrike"'), 110), route);
    const plain = await convert(deck(content(""), 110), route);
    assert.deepEqual(display.glyphs, plain.glyphs, "decoration leaves text, font, color and placement unchanged");
    assert.ok(new Set(display.glyphs.map(g => g.baselineY)).size > 1);
    assert.deepEqual(struckText(display), ([["Before", 0], ["caféAVTargetwordswrapped", 1], ["After", 0]] as const).flatMap(([text, count]) => Array.from(text).map(c => [c, count])));
    assert.ok(display.paths.length > 3);
    for (const path of display.paths) {
      assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
      near(path.strokeWidth, size * thickness / 2048);
      const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
      assert.equal(points.length, 2);
      const glyphs = display.glyphs.filter(g => Math.abs(g.baselineY + size * position / 2048 - points[0]!.y) < 0.002 && g.matrix[4] >= points[0]!.x - 0.002 && g.matrix[4] < points[1]!.x - 0.002);
      assert.ok(glyphs.length);
      near(points[0]!.x, glyphs[0]!.matrix[4]);
      near(points[1]!.x, glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth);
    }
  });
}
for (const failure of ["budget", "cancel", "run attribute", "default attribute"] as const) it(`preserves struck source and existing PDF on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const properties = `strike="${"x".repeat(65)}"`;
  const input = deck(failure === "default attribute" ? `<a:pPr><a:defRPr ${properties}/></a:pPr>` + run("Target")
    : run("Target", failure === "run attribute" ? properties : 'strike="sngStrike"')), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel struck slide"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const convert = () => runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure.endsWith("attribute")) assert.equal((await convert()).exitCode, 1);
    else await assert.rejects(convert());
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
