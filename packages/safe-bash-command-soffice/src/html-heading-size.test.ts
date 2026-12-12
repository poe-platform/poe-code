import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

// Recorded LibreOffice WASM 24.8.8 HTML heading defaults, in points.
for (const [tag, size] of [["h1", 24], ["h2", 18], ["h3", 14], ["h4", 12], ["h5", 10], ["h6", 7]] as const) {
  for (const route of ["command", "async", "sync"] as const) {
    for (const bodySize of [undefined, 30]) {
      test(`HTML ${tag} PDF retains default and authored sizes (${route}, body ${bodySize ?? "default"})`, async () => {
        const html = `<html><body style="${bodySize === undefined ? "" : `font-size:${bodySize}pt`}"><p>Before</p>` +
          `<${tag}>Heading <span style="font-size:36pt">Override</span> Reset</${tag}>` +
          `<${tag} style="font-family:Arial;font-size:12pt;color:#000000">Explicit</${tag}><p>After</p></body></html>`;
        const source = new TextEncoder().encode(html), fs = createMemoryFuseFileSystem();
        const files = new Map([["/heading.html", source]]);
        await writeFuseFile(fs, "/heading.html", source);
        const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/heading.html"];
        let stderr = "";
        const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
          await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
            signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/output/heading.pdf") : files.get("/output/heading.pdf")!);
        const glyphs = Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs).flat().filter(glyph => glyph.unicode.trim());
        const expected = [["Before", bodySize ?? 12], ["Heading", bodySize ?? size], ["Override", 36],
          ["Reset", bodySize ?? size], ["Explicit", 12], ["After", bodySize ?? 12]] as const;
        assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontSize]),
          expected.flatMap(([text, size]) => Array.from(text, character => [character, size])));
        assert.deepEqual(await readFuseFile(fs, "/heading.html"), source);
        assert.deepEqual(files.get("/heading.html"), source);
      });
    }
  }
}
