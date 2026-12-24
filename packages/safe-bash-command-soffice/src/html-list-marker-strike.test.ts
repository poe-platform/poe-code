import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-list-marker-strike-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. At 12pt Liberation Serif,
// strikes sit 3.1pt above the baseline and are 0.7pt thick. Check coverage,
// including the separator, independently of path splitting and page layout.
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
function check(output: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  const first = sample.name.endsWith("first") ? "Alpha Bravo" : sample.name.endsWith("split") ? "AlphaBravo" : "Alpha";
  assert.equal(glyphs.map(g => g.unicode).join(""), `Before1. ${first}2. Beta3. GammaAfter`);
  const covering = (x: number, baseline: number) => paths.filter(path => {
    const [start, end] = path.segments;
    return start?.kind === "move" && end?.kind === "line" && start.x < x && end.x > x && Math.abs(start.y - baseline) < 5;
  });
  for (const [index, label] of ["1", "2", "3"].entries()) {
    const at = glyphs.findIndex(g => g.unicode === label), marker = glyphs[at]!, body = glyphs[at + 3]!;
    const strokes = covering(marker.matrix[4] + marker.advanceWidth / 2, marker.baselineY);
    assert.equal(strokes.length > 0, sample.markers[index], `marker ${label}`);
    assert.equal(covering(glyphs[at + 1]!.matrix[4] + 1, marker.baselineY).length > 0, sample.markers[index], "period");
    assert.equal(covering(body.matrix[4] - 1, marker.baselineY).length > 0, sample.markers[index], "separator");
    for (const stroke of strokes) {
      assert.equal(stroke.segments[0]!.kind, "move");
      if (stroke.segments[0]!.kind !== "move") continue;
      assert.ok(Math.abs(stroke.segments[0]!.y - marker.baselineY - 3.1) < 0.05);
      assert.ok(Math.abs(stroke.strokeWidth - 0.7) < 0.001);
    }
    assert.equal(covering(body.matrix[4] + body.advanceWidth / 2, body.baselineY).length > 0, sample.body[index], `body ${label}`);
  }
  for (const glyph of [glyphs[0]!, glyphs.at(-1)!])
    assert.equal(covering(glyph.matrix[4] + glyph.advanceWidth / 2, glyph.baselineY).length, 0, "outside list");
}

for (const sample of cases) test(`HTML ordered-marker decoration: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/output/input.pdf")!, sample);
  assert.deepEqual(input, original);
});

test("ordered-marker strike distinguishes whole and merged spans", () => {
  const whole = parseHtmlBlocks('<ol><li><s>AlphaBravo</s></li></ol>')[0]!;
  const split = parseHtmlBlocks('<ol><li><s>Alpha</s><s>Bravo</s></li></ol>')[0]!;
  assert.deepEqual(whole.styles!.slice(1), split.styles!.slice(1));
  assert.equal(whole.styles![0]!.strike, true);
  assert.ok(!split.styles![0]!.strike);
});

test("ordered-marker strike restores nested scopes, resets and counters", () => {
  const blocks = parseHtmlBlocks('<ol start="7" style="text-decoration:line-through"><li><span style="text-decoration:none"> ' +
    '<s>Alpha</s> </span><ol style="text-decoration:none"><li>Child</li></ol>Tail</li>' +
    '<li value="12"><p style="text-decoration:none">Beta</p></li><li>Gamma</li></ol><ol><li>Next</li></ol>');
  assert.deepEqual(blocks.map(block => block.text), ["7. Alpha", "1. Child", "Tail", "12. Beta", "13. Gamma", "1. Next"]);
  assert.deepEqual(blocks.flatMap(block => block.styles!.filter(style => style.htmlListMarker).map(style => !!style.strike)),
    [true, false, false, true, false]);
});

test("HTML ordered-marker strike survives the command filesystem route", async () => {
  const sample = cases.find(sample => sample.name === "ol-line-through-list")!;
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    check(await readFuseFile(fs, "/output/input.pdf"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`HTML struck numbering preserves output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(cases.find(sample => sample.name === "ol-line-through-list")!.html);
  const previous = new TextEncoder().encode("saved PDF"), controller = new AbortController(), reason = new Error("cancel struck numbering");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/output/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/output/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});
