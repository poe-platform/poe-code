import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-story-character-spacing/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
// Input document/story/style parts are unchanged; unused Office metadata is omitted.
// Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2; no oracle runs in tests.
for (const route of ["command", "file", "async", "sync"] as const) for (const sample of measurements.filter(sample => route === "command" || route === "sync" || sample.name.endsWith("-spacing-inherited")))
it(`preserves story character spacing ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-character-spacing/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
  const story = glyphs.filter(g => sample.story === "header" ? g.baselineY > 722 : g.baselineY < 92);
  assert.equal(story.map(g => g.unicode).join(""), sample.text);
  const body = glyphs.filter(g => !story.includes(g));
  assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  const baselines = [...new Set(body.map(g => g.baselineY))];
  assert.equal(baselines.length, sample.bodyBaselines.length);
  for (const [index, baseline] of baselines.entries())
    assert.ok(Math.abs(792 - baseline - sample.bodyBaselines[index]!) < 0.06, "body paragraph geometry");
  for (const glyph of body) assert.equal(glyph.fontSize, 12);
  const anchor = story[0]!, reference = sample.origins[0]!;
  for (const [index, glyph] of story.entries()) {
    const expected = sample.origins[index]!;
    assert.equal(glyph.fontSize, 12);
    assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
    assert.ok(Math.abs(glyph.matrix[4] - anchor.matrix[4] - (expected[0]! - reference[0]!)) < 0.25,
      `glyph ${index} x: ${glyph.matrix[4] - anchor.matrix[4]}, expected ${expected[0]! - reference[0]!}`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected[1]!) < 0.06, `glyph ${index} baseline: ${792 - glyph.baselineY}, expected ${expected[1]}`);
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    const previous = story[index - 1], origin = sample.origins[index - 1];
    if (glyph.unicode === "H" && previous?.unicode === "H" && origin && expected[1] === origin[1])
      assert.ok(Math.abs(glyph.matrix[4] - previous.matrix[4] - expected[0]! + origin[0]!) < 0.02, "adjacent character advance");
  }
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`character-spaced stories preserve source and output on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-story-character-spacing/character-metrics-expanded-header-spacing-inherited.docx", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel character-spaced story");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
