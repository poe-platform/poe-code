import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { DocxStoryLines } from "./docx-stories.js";

async function convert(content: string, story: string, route: string, font = "Arial") {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 ${font};}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720 {${"\\" + story}\pard\f0\fs48 ${content}\par}\pard\f0\fs24 Body\par}`);
  const files = new Map([["/input.rtf", input.slice()]]), args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(files.get("/input.rtf"), input);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Adjacent origins from the supplied LibreOffice WASM 24.8.8 PDFs, at 24pt.
const references = [
  ["Arial", [12,13.344,7.992,13.344,13.344,6.648,5.352,14.232,14.232,14.232,12.888,15.984,17.328,6.648,17.328,17.328,17.328,17.328,17.328],
    [14.64,13.344,7.992,13.344,13.344,6.648,6.648,15.984,15.984,15.984,14.64,15.984,17.328,6.648,17.328,17.328,17.328,17.328,17.328]],
  ["Times New Roman", [12.984,10.632,7.56,12,10.632,6.648,4.68,14.232,14.232,14.664,12.744,17.328,15.984,6,17.328,17.328,17.328,17.328,17.328],
    [14.64,10.632,7.992,12,10.632,6.648,6,17.328,17.328,17.328,14.64,17.328,15.984,6,17.328,17.328,17.328,17.328,17.328]]
] as const;

for (const route of ["command", "file", "async", "sync"]) for (const story of ["header", "footer"]) {
  for (const [font, enabled, disabled] of references) for (const control of ["", "\\kerning0", "\\kerning1", "\\kerning48"]) {
    it(`${story} pair advances for ${font} ${control || "default"} (${route})`, async () => {
      const {glyphs} = await convert(`${control ? control + " " : ""}Target AVATAR HHHHHH`, story, route, font);
      const selected = glyphs.filter(g => g.fontSize === 24);
      assert.equal(selected.map(g => g.unicode).join(""), "Target AVATAR HHHHHH");
      let relative = 0;
      (control === "\\kerning0" ? disabled : enabled).forEach((advance, i) => {
        relative += advance;
        assert.ok(Math.abs(selected[i + 1]!.matrix[4] - selected[0]!.matrix[4] - relative) < 0.3, `relative glyph ${i + 1}`);
        const actual = selected[i + 1]!.matrix[4] - selected[i]!.matrix[4];
        assert.ok(Math.abs(actual - advance) < 0.05, `pair ${i}: ${actual} vs ${advance}`);
      });
    });
  }
  it(`${story} restores scoped kerning and plain (${route})`, async () => {
    const {glyphs} = await convert(String.raw`Ta{\kerning0 Ta{\kerning48 Ta}Ta}Ta\kerning0 Ta\plain\f0\fs48 Ta`, story, route);
    const deltas = glyphs.flatMap((g, i) => g.unicode === "T" ? [glyphs[i + 1]!.matrix[4] - g.matrix[4]] : []);
    assert.equal(deltas.length, 7);
    [12, 14.64, 12, 14.64, 12, 14.64, 12].forEach((advance, i) => assert.ok(Math.abs(deltas[i]! - advance) < 0.05));
  });
  it(`${story} word underlines follow kerned glyph bounds (${route})`, async () => {
    const {glyphs, paths} = await convert(String.raw`\ulw Target AVATAR`, story, route);
    const selected = glyphs.filter(g => g.fontSize === 24);
    const strokes = paths.filter(p => p.segments[0]?.kind === "move" && Math.abs(p.segments[0].y - selected[0]!.baselineY) < 15);
    assert.equal(strokes.length, 2);
    for (const [i, [first, last, width]] of [[0, 5, 6.672], [7, 12, 17.328]].entries()) {
      const [start, end] = strokes[i]!.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(start.x - selected[first!]!.matrix[4]) < 0.05);
      assert.ok(Math.abs(end.x - selected[last!]!.matrix[4] - width!) < 0.05);
    }
  });
  for (const alignment of ["\\ql", "\\qr", "\\qc"]) for (const control of ["\\kerning0", "\\kerning1"]) {
    it(`${story} aligns and decorates the painted advance ${alignment} ${control} (${route})`, async () => {
      const {glyphs, paths} = await convert(`${alignment}${control}\\ul\\strike TaTa`, story, route);
      const selected = glyphs.filter(g => g.fontSize === 24);
      const left = selected[0]!.matrix[4], right = selected.at(-1)!.matrix[4] + 13.344;
      assert.ok(Math.abs((alignment === "\\qr" ? right - 540 : alignment === "\\qc" ? (left + right) / 2 - 306 : left - 72)) < 0.05);
      const strokes = paths.filter(p => p.segments[0]?.kind === "move" && Math.abs(p.segments[0].y - selected[0]!.baselineY) < 15);
      assert.equal(strokes.length, 2);
      for (const stroke of strokes) {
        const [start, end] = stroke.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        assert.ok(Math.abs(start.x - left) < 0.05);
        assert.ok(Math.abs(end.x - right) < 0.05);
      }
    });
  }
}

for (const autoKerning of [false, true]) it(`story wrapping uses painted advances with kerning ${autoKerning}`, () => {
  const lines = new DocxStoryLines(80, 792);
  // At 24pt, three Ta pairs fit only with kerning; the following word moves whole.
  for (const char of "TaTaTa TaTa") lines.add(char, {fontFamily: "Arial", size: 24, autoKerning});
  lines.endLine();
  assert.deepEqual(lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), autoKerning ? ["TaTaTa", "TaTa"] : ["TaTaT", "a TaTa"]);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) it(`kerned stories preserve source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode(String.raw`{\rtf1{\header\kerning1 Target AVATAR}{\footer\kerning0 Target AVATAR}Body}`);
  const previous = new TextEncoder().encode("previous PDF"), reason = new Error("cancel story kerning");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    (error: unknown) => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

it("keeps justified story word origins consistent with kerned painting", () => {
  const lines = new DocxStoryLines(100, 792);
  lines.alignment = "both";
  lines.add("Ta AV Ta", {fontFamily: "Arial", size: 24, autoKerning: true});
  lines.endLine(undefined, true);
  const last = lines.lines[0]!.runs.at(-1)!;
  // Two expanded spaces each round to twips and two integer PDF adjustments.
  assert.ok(Math.abs(last.x + 25.344 - 100) < 0.25);
});
