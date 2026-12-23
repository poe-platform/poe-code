import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/rtf-default-font.json" with {type: "json"};

for (const mode of ["command", "async", "sync"] as const) for (const sample of reference.cases) {
  it(`matches reference RTF default font and authored controls: ${sample.name} (${mode})`, async () => {
    const input = new TextEncoder().encode(sample.input), files = new Map([["/input.rtf", input]]);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
      let stderr = "";
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.rtf") : files.get("/input.rtf"), input);
      const document = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
      assert.equal(document.pageCount, 1);
      const glyphs = document.getPage(0).evaluateDisplayList().glyphs;
      const expected = sample.spans.flatMap(span => [...span.text].map((char, i) => ({char, font: span.font, size: span.size, color: span.color, origin: span.origins[i]!})));
      assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.char).join(""));
      // Keep the separately recorded, pre-existing command run and trailing-space
      // offsets explicit; do not absorb them into a broader reference tolerance.
      const residuals = new Map([...sample.xResiduals, ...(mode === "command" ? sample.commandXResiduals : [])].map(([index, delta]) => [index!, delta!]));
      for (const [i, g] of glyphs.entries()) {
        const target = expected[i]!, context = `${sample.name} glyph ${i} (${g.unicode})`;
        // The reference subsets truncate the BoldItalic PostScript name.
        assert.ok(g.fontName.startsWith(target.font), `${context}: ${g.fontName} vs ${target.font}`);
        assert.equal(g.fontSize, target.size, context);
        assert.deepEqual([g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255)), target.color, context);
        assert.ok(Math.abs(g.matrix[4] - target.origin[0]! - (residuals.get(i) ?? 0)) < 0.002, `${context}: x ${g.matrix[4]} vs ${target.origin[0]}`);
        assert.ok(Math.abs(g.baselineY - target.origin[1]!) < 0.002, `${context}: y ${g.baselineY} vs ${target.origin[1]}`);
      }
    } finally { await fs.destroy(); }
  });
}
