import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import samples from "./fixtures/html-address-boundaries.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Check ADDRESS boundaries
// and their zero intermediate gap. Null advances leave other address spacing
// and nested paragraph leading outside this regression's scope.
for (const sample of samples) test(`HTML address boundaries: ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.html).digest("hex"), sample.inputSha256);
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const format of ["txt", "pdf"]) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      if (format === "txt") assert.equal(new TextDecoder().decode(output), sample.text);
      else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
        assert.deepEqual(baselines.map(y => glyphs.filter(glyph => glyph.baselineY === y).map(glyph => glyph.unicode).join("")), sample.lines);
        for (const [index, expected] of sample.advances.entries()) {
          if (expected === null) continue;
          const actual = baselines[index]! - baselines[index + 1]!;
          assert.ok(Math.abs(actual - expected) < 0.01,
            `${sample.lines[index]} to ${sample.lines[index + 1]}: ${actual}pt, expected ${expected}pt`);
        }
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

test("address boundaries preserve paragraph structure and scoped normal overrides", () => {
  const blocks = parseHtmlBlocks('<p>Before</p>Lead<address>Alpha<br>Beta</address>' +
    '<address style="font-style:italic">Gamma<span style="font-style:normal">Normal</span></address>' +
    'Tail<p><i>Italic<span style="font-style:normal">Normal</span></i></p><p>After</p>');
  assert.deepEqual(blocks.map(block => block.text), ["Before", "Lead", "Alpha\nBeta", "GammaNormal", "Tail", "ItalicNormal", "After"]);
  assert.deepEqual(blocks[3]!.styles!.map(run => [run.start, run.end, run.italic]), [[0, 5, true], [5, 11, false]]);
  assert.deepEqual(blocks[5]!.styles!.map(run => [run.start, run.end, run.italic]), [[0, 6, true], [6, 12, false]]);
  for (const index of [0, 5, 6]) {
    assert.deepEqual(blocks[index]!.lineSpacing, {line: 276, rule: "auto"});
    assert.equal(blocks[index]!.spaceAfter, 14.15);
  }
});

for (const format of ["pdf", "txt"]) for (const failure of ["input limit", "output limit", "cancellation"] as const)
test(`HTML address ${format} output stays atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(samples[1]!.html);
  const previous = new TextEncoder().encode("saved output"), controller = new AbortController(), reason = new Error("cancel conversion");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, `/output/input.${format}`, previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"]),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, `/output/input.${format}`), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), [`input.${format}`]);
  } finally {await fs.destroy();}
});
