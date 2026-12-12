import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { docxStoryLayout, type DocxStories } from "./docx-stories.js";

// Recorded LibreOffice WASM 24.8.8.0.0 / converter 2.7.2 (wrapper b72a3d5,
// self-reported core d1c9e0e4). Baselines are measured from the page top.
const fixtures: {name: string; input: string; baselines: number[]; sizes: number[]}[] = JSON.parse(
  await readFile(new URL("./fixtures/rtf-footer-wrap-anchor.json", import.meta.url), "utf8"));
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
it(`anchors the final rendered footer line: ${fixture.name} (${route})`, async () => {
  const pdf = (await convert(fixture.input.slice(0, -1) + String.raw`\page Body\par}`, route))!;
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs.filter(g => g.unicode !== " ");
    const footer = glyphs.filter(g => g.baselineY < 100), body = glyphs.filter(g => g.baselineY >= 100);
    assert.equal(footer.map(g => g.unicode).join(""), "HHAB");
    assert.equal(body.map(g => g.unicode).join(""), "Body");
    near(792 - footer[0]!.baselineY, fixture.baselines[0]!);
    near(792 - footer[2]!.baselineY, fixture.baselines[1]!);
    near(footer[0]!.baselineY - footer[2]!.baselineY, fixture.baselines[1]! - fixture.baselines[0]!, 0.051);
    assert.deepEqual(footer.map(g => g.fontSize), [fixture.sizes[0], fixture.sizes[0], fixture.sizes[1], fixture.sizes[1]]);
    assert.equal(footer[0]!.baselineY === footer[2]!.baselineY, fixture.name.endsWith("-wide"));
    near(792 - body[0]!.baselineY, fixture.baselines[2]!);
  }
});

for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const style of ["", String.raw`\b`, String.raw`\i`, String.raw`\b\i`])
it(`anchors the final ${family} ${style || "regular"} line independently of earlier fonts`, async () => {
  const positions: number[][] = [];
  for (const mode of ["wrap", "manual"]) {
    const source = fixtures.find(f => f.name === `first36-last8-${mode}`)!.input
      .replace("Arial;", `Arial;}{\\f1 ${family};`)
      .replace(String.raw`{\fs16 AB}`, String.raw`{\f1${style}\fs16\cf1 AB}`)
      .replace(String.raw`\dntblnsbdb`, String.raw`{\colortbl;\red255\green0\blue0;}\dntblnsbdb`)
      .replace(String.raw`\footery720`, String.raw`\footery1080`);
    const pdf = (await convert(source, "command"))!;
    const footer = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.baselineY < 100 && g.unicode !== " ");
    assert.equal(footer.map(g => g.unicode).join(""), "HHAB");
    for (const glyph of footer.slice(2)) assert.deepEqual(glyph.color, {r: 1, g: 0, b: 0});
    positions.push(footer.map(g => g.baselineY));
  }
  positions[0]!.forEach((baseline, index) => near(baseline, positions[1]![index]!, 0.001));
});

for (const failure of ["cancellation", "output limit"] as const)
it(`keeps wrapped footer output atomic on ${failure}`, async () => {
  await convert(fixtures[0]!.input, "command", failure);
});

it("anchors only the final line's lowered text, without adding image height to descent", () => {
  const stories: DocxStories<string> = {footerDescent: 20, header: [], footer: [
    {text: "H", size: 36}, {image: "earlier", width: 10, height: 60}, {text: "\n"},
    {text: "X", size: 8, baselineRise: -4}, {image: "last", width: 10, height: 32}, {text: "\n"}
  ], margins: {top: 144, bottom: 72, left: 72, right: 72, header: 36, footer: 36}};
  const baseline = () => {
    const layout = docxStoryLayout(612, 792, stories), last = layout.footer.at(-1)!;
    return layout.footerY - layout.footer[0]!.height - last.ascent!;
  };
  near(baseline(), 41.7);
  stories.footer.splice(4, 1);
  near(baseline(), 41.7);
  stories.footer[3] = {text: "X", size: 8, baselineRise: 4};
  near(baseline(), 36);
});
