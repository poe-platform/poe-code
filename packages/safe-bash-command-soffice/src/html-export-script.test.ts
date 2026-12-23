import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-pdf-script-cases.json" with {type: "json"};

// Reuse the recorded direct WASM HTML metrics to qualify exported HTML on reread.
// ODT's independent script scaling is outside this HTML round-trip contract.
for (const sample of cases) test(`HTML export retains recorded script metrics: ${sample.name}`, async t => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.html", input);
  for (const directory of ["/first", "/second"]) {
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "html", "--outdir", directory, directory === "/first" ? "/input.html" : "/first/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const exported = await readFuseFile(fs, `${directory}/input.html`);
    const html = new TextDecoder().decode(exported);
    assert.equal(html.includes("<sup>"), sample.runs.some(run => run.rise > 0));
    assert.equal(html.includes("<sub>"), sample.runs.some(run => run.rise < 0));
    const files = new Map([["/export.html", exported]]);
    const reread = runSofficeCliSync(["--convert-to", "pdf", "/export.html"], files);
    assert.equal(reread.exitCode, 0, reread.stderr);
    const pdf = PdfDocument.load(files.get("/export.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(glyph => ({text: glyph.unicode, size: Math.round(glyph.fontSize * 100) / 100,
      rise: Math.round((glyph.baselineY - glyphs[0]!.baselineY) * 100) / 100})),
    sample.runs.flatMap(run => Array.from(run.text, text => ({text, size: run.size, rise: run.rise}))));
  }
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
});

for (const route of ["async", "sync"] as const) test(`HTML export preserves styled scripts and plain small text (${route})`, async () => {
  const input = new TextEncoder().encode('<p style="font-size:20pt">A<sup><b>B</b></sup><sub><i>C</i></sub><span style="font-size:16pt">D</span>E</p>');
  const files = new Map([["/input.html", input]]), args = ["--convert-to", "html", "--outdir", "/output", "/input.html"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = new TextDecoder().decode(files.get("/output/input.html")!);
  const [block] = parseHtmlBlocks(html);
  assert.equal(block!.text, "ABCDE");
  assert.deepEqual(block!.styles!.map(style => [block!.text!.slice(style.start, style.end), style.size,
    style.htmlEscapement?.percent ?? 0, style.bold, style.italic]),
  [["A", 20, 0, false, false], ["B", 16, 33, true, false], ["C", 16, -8, false, true], ["D", 16, 0, false, false], ["E", 20, 0, false, false]]);
  assert.deepEqual(files.get("/input.html"), input);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`HTML script export remains atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel HTML script export");
  t.after(() => fs.destroy());
  const input = new TextEncoder().encode(cases.find(sample => sample.name === "super-cell")!.html), previous = new TextEncoder().encode("previous HTML");
  await writeFuseFile(fs, "/input.html", input);
  await mkdirFusePath(fs, "/output");
  await writeFuseFile(fs, "/output/input.html", previous);
  const entries = await readFuseDirectory(fs, "/output");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "html", "--outdir", "/output", "/input.html"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
  error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/output/input.html"), previous);
  assert.deepEqual(await readFuseDirectory(fs, "/output"), entries);
});
