import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

async function convert(source: string, route: string) {
  const input = new TextEncoder().encode(source), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
  let stderr = "";
  const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(input, original);
  assert.deepEqual(files.get("/input.rtf"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
  return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
}

for (const route of ["command", "async", "sync"]) for (const story of ["header", "footer"]) {
  // Recorded LibreOffice 24.8 WASM Arial metrics, shared with body superscripts.
  for (const [size, reduced, rise] of [[12, 7, 4.75], [18, 10.4, 7.15], [24, 13.9, 9.45]] as const) {
    test(`RTF ${story} superscript size and scoped resets at ${size}pt (${route})`, async () => {
      const pdf = await convert(String.raw`{\rtf1{\fonttbl{\f0 Arial;}}{${"\\" + story}\f0\fs${size * 2} A{\super B{\nosupersub C}D\nosupersub E\super F}G\super H\nosupersub I\par}\f0\fs24 Body}`, route);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => "ABCDEFGHI".includes(g.unicode));
      // The body B is below the header and above the footer.
      const selected = glyphs.filter(g => story === "header" ? g.baselineY > 730 : g.baselineY < 100);
      assert.equal(selected.map(g => g.unicode).join(""), "ABCDEFGHI");
      for (const glyph of selected) {
        const raised = "BDFH".includes(glyph.unicode);
        assert.equal(glyph.fontSize, raised ? reduced : size, `${glyph.unicode} size`);
        assert.ok(Math.abs(glyph.baselineY - selected[0]!.baselineY - (raised ? rise : 0)) < 0.001, `${glyph.unicode} baseline`);
      }
    });
  }
  test(`RTF ${story} separates equal-size glyphs at different baselines (${route})`, async () => {
    const pdf = await convert(String.raw`{\rtf1{\fonttbl{\f0 Arial;}}{${"\\" + story}\f0\fs24 A{\super B}\fs14 C\fs24 D\par}Body}`, route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => story === "header" ? g.baselineY > 730 : g.baselineY < 100);
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABCD");
    assert.deepEqual(glyphs.map(g => g.fontSize), [12, 7, 7, 12]);
    for (const [index, glyph] of glyphs.entries()) assert.ok(Math.abs(glyph.baselineY - glyphs[0]!.baselineY - (index === 1 ? 4.75 : 0)) < 0.001);
  });
  for (const decoration of ["", "\\ul", "\\uldb", "\\strike", "\\striked"]) {
    test(`RTF ${story} superscript decoration ${decoration || "none"} follows styled glyphs (${route})`, async () => {
      const run = String.raw`\f0\fs48 A{\super\b\i\cf1${decoration} Raised}Z`;
      const pdf = await convert(String.raw`{\rtf1{\fonttbl{\f0 Arial;}}{\colortbl;\red255;}{${"\\" + story} ${run}\par}${run}}`, route);
      const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
      const body = glyphs.filter(g => g.baselineY > 100 && g.baselineY < 730);
      const selected = glyphs.filter(g => story === "header" ? g.baselineY > 730 : g.baselineY < 100);
      assert.equal(selected.map(g => g.unicode).join(""), "ARaisedZ");
      assert.equal(body.map(g => g.unicode).join(""), "ARaisedZ");
      for (const [index, glyph] of selected.entries()) {
        const control = body[index]!;
        assert.equal(glyph.fontSize, control.fontSize);
        assert.ok(Math.abs(glyph.advanceWidth - control.advanceWidth) < 0.000001, "body and story glyph paint advances match");
        assert.equal(glyph.fontName, index === 0 || index === 7 ? "LiberationSans" : "LiberationSans-BoldItalic");
        assert.deepEqual(glyph.color, index === 0 || index === 7 ? {r: 0, g: 0, b: 0} : {r: 1, g: 0, b: 0});
        assert.ok(Math.abs(glyph.baselineY - selected[0]!.baselineY - control.baselineY + body[0]!.baselineY) < 0.001);
      }
      const strokes = (baseline: number) => paths.filter(path => {
        const first = path.segments[0];
        return first?.kind === "move" && Math.abs(first.y - baseline) < 15;
      }).map(path => ({width: path.strokeWidth, color: path.strokeColor, points: path.segments.map(point => {
        assert.ok(point.kind === "move" || point.kind === "line");
        return [Math.round(point.x * 1000) / 1000, Math.round((point.y - baseline) * 1000) / 1000];
      })}));
      const actual = strokes(selected[1]!.baselineY), expected = strokes(body[1]!.baselineY);
      assert.equal(actual.length, decoration === "" ? 0 : decoration === "\\uldb" || decoration === "\\striked" ? 2 : 1);
      // Stories join the decorated run; body output may split it at glyphs.
      // Check painted coverage and baseline metrics, not PDF stroke partitioning.
      for (const stroke of actual) {
        assert.ok(Math.abs(stroke.points[0]![0]! - selected[1]!.matrix[4]) < 0.001);
        assert.ok(Math.abs(stroke.points.at(-1)![0]! - selected[6]!.matrix[4] - selected[6]!.advanceWidth) < 0.001);
        const control = expected.find(path => path.points[0]![1] === stroke.points[0]![1]);
        assert.ok(control);
        assert.equal(stroke.width, control.width);
        assert.deepEqual(stroke.color, control.color);
        assert.equal(stroke.points.at(-1)![1], control.points.at(-1)![1]);
      }
    });
  }
}

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`RTF superscript stories preserve source and output on ${failure}`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1{\header A{\super B}C}{\footer D{\super E}F}Body}`);
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  const reason = new Error("cancel RTF superscript story");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
  error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
