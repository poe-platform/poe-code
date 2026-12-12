import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { docxStoryLayout, type DocxStories } from "./docx-stories.js";

// Recorded LibreOffice WASM 24.8.8.0.0 / converter 2.7.2 (wrapper b72a3d5,
// self-reported core d1c9e0e4). Wide-case X coordinates are recorded WASM
// advances anchored at our 72pt margin, excluding its 0.1pt origin offset.
// Wrapped/manual X coordinates retain the renderer's line-break controls.
const fixtures: {name: string; input: string; baseline: number; x: number[]; sizes: number[]}[] = JSON.parse(
  await readFile(new URL("./fixtures/rtf-header-wrap-anchor.json", import.meta.url), "utf8"));
const near = (actual: number, expected: number, tolerance = 0.101) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

async function convert(source: string, route: string, failure?: "cancellation" | "output limit") {
  const input = new TextEncoder().encode(source), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
    let diagnostic = "";
    const io = {stdout: {async write() { if (failure === "cancellation") controller.abort(); }},
      stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
    const execute = async () => route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else {
      const result = await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    if (failure) { assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous); return; }
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file", "async", "sync"]) for (const fixture of fixtures)
it(`anchors the first rendered header line: ${fixture.name} (${route})`, async () => {
  const pdf = (await convert(fixture.input.slice(0, -1) + String.raw`\page Body\par}`, route))!;
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs.filter(g => g.unicode !== " ");
    const header = glyphs.filter(g => g.baselineY > 652), body = glyphs.filter(g => g.baselineY <= 652);
    assert.equal(header.map(g => g.unicode).join(""), "HHHHAB");
    assert.equal(body.map(g => g.unicode).join(""), "Body");
    near(792 - header[0]!.baselineY, fixture.baseline);
    assert.deepEqual(header.map(g => g.fontSize), fixture.sizes);
    // Mixed-font reference advances use the same 0.04pt PDF rounding tolerance
    // as the boundary-kerning tests; unchanged glyphs retain the tighter check.
    header.forEach((g, index) => near(g.matrix[4], fixture.x[index]!, fixture.name.endsWith("-wide") && index >= 4 ? 0.04 : 0.002));
    assert.equal(header[0]!.baselineY === header[4]!.baselineY, fixture.name.endsWith("-wide"));
    near(792 - body[0]!.baselineY, 155.25);
  }
});

for (const width of [85, 87]) it(`resolves first-line ascent at the ${width}pt wrap boundary and authored header offset`, async () => {
  const source = fixtures.find(f => f.name === "font0-size36-wide")!.input.replace("\\margr6800", `\\margr${12240 - 1440 - width * 20}`);
  const pdf = (await convert(source.replace("\\headery720", "\\headery1080"), "command"))!;
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode === "H");
  near(792 - glyphs[0]!.baselineY, (width === 85 ? 47.25 : 69.8) + 18);
});

for (const size of [9, 18, 24]) it(`uses the actual ${size}pt Courier first line after wrapping`, async () => {
  const baselines = [];
  for (const mode of ["wrap", "manual"]) {
    const source = fixtures.find(f => f.name === `font1-size36-${mode}`)!.input
      .replace(String.raw`\pard\f0\fs24 HHHH`, String.raw`\pard\f2\fs${size * 2} H`);
    const pdf = (await convert(source, "command"))!;
    const glyph = pdf.getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === "H")!;
    assert.equal(glyph.fontSize, size);
    baselines.push(glyph.baselineY);
  }
  near(baselines[0]!, baselines[1]!, 0.001);
});

for (const failure of ["cancellation", "output limit"] as const)
it(`keeps wrapped header output atomic on ${failure}`, async () => {
  await convert(fixtures[0]!.input, "command", failure);
});

it("retains raised text and inline images on the first rendered line only", () => {
  const stories: DocxStories<string> = {headerAscent: 60, header: [
    {text: "H", size: 12}, {text: "X", size: 7, baselineRise: 20}, {image: "first", width: 10, height: 32},
    {text: "\n"}, {image: "later", width: 10, height: 60}, {text: "\n"}
  ], footer: [], margins: {top: 200, bottom: 72, left: 72, right: 72, header: 36, footer: 36}};
  let layout = docxStoryLayout(612, 792, stories);
  near(792 - (layout.headerY - layout.header[0]!.ascent!), 68);
  stories.header.splice(2, 1);
  layout = docxStoryLayout(612, 792, stories);
  near(792 - (layout.headerY - layout.header[0]!.ascent!), 62.6);
});
