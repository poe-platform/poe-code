import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-empty-note-line-placement/reference.json" with {type: "json"};

// Actual Matbee 2.7.2 / LibreOffice WASM 24.8.8 loadable one/two-break pairs.
// Only the added interior line advance is qualified. Full recorded arrays retain
// note-label, absolute placement and navigation-link differences; the buffered
// 22pt advance and the older empty-versus-X relation remain unresolved.
for (const route of ["command", "sync"] as const) for (const pair of reference)
it(`uses the authored interior note break height (${pair.variant}, ${route})`, async () => {
  const baselines: number[] = [], referenceBaselines: number[] = [], hashes: string[] = [];
  for (const sample of pair.cases) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-empty-note-line-placement/${sample.input}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const original = input.slice(), inputPath = "/" + sample.input;
    const outputPath = "/output/" + sample.input.slice(0, -5) + ".pdf";
    const fs = createMemoryFuseFileSystem(), files = new Map([[inputPath, input]]);
    try {
      await mkdirFusePath(fs, "/output");
      await writeFuseFile(fs, inputPath, input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", inputPath];
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(route === "sync" ? files.get(inputPath) : await readFuseFile(fs, inputPath), original);
      const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
      hashes.push(createHash("sha256").update(output).digest("hex"));
      if (route === "sync") assert.equal(hashes.at(-1), sample.before.sync.sha256,
        "buffered note output and its measured residuals remain byte-exact");
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, before = sample.before[route].pages[0]!.glyphs;
      assert.equal(glyphs.length, before.length);
      assert.deepEqual(glyphs.map(g => [g.unicode, g.charCode, g.fontName, g.fontSize, g.color, g.advanceWidth, g.matrix.slice(0, 5)]),
        before.map(g => [g.unicode, g.charCode, g.fontName, g.fontSize, g.color, g.advanceWidth, g.matrix.slice(0, 5)]));
      const after = glyphs.map(g => g.unicode).join("").indexOf("After");
      assert.ok(after >= 0);
      assert.equal(new Set(glyphs.slice(after, after + 5).map(g => g.baselineY)).size, 1);
      baselines.push(glyphs[after]!.baselineY);
      const wanted = sample.reference[0]!.glyphs;
      const referenceAfter = wanted.map(g => g.unicode).join("").indexOf("After");
      assert.ok(referenceAfter >= 0);
      referenceBaselines.push(wanted[referenceAfter]!.baselineY);
    } finally {await fs.destroy();}
  }
  assert.equal(baselines.length, 2);
  if (route === "command") {
    const added = baselines[0]! - baselines[1]!, referenceAdded = referenceBaselines[0]! - referenceBaselines[1]!;
    assert.ok(Math.abs(added - referenceAdded) < 0.0001,
      `added interior blank advance ${added}, reference ${referenceAdded}`);
    assert.deepEqual(hashes, pair.cases.map(sample => sample.commandSHA256),
      "qualified complete outputs preserve remaining note paint and record absolute residuals");
  }
});
