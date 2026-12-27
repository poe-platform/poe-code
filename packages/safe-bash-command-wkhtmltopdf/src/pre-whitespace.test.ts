import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

async function render(text: string, sdk: boolean) {
  const fs = createMemoryFuseFileSystem();
  const memoryBudget = new PdfMemoryBudget(32 * 1024 * 1024);
  const input = new TextEncoder().encode(`<pre>${text}</pre><p>CCCC</p>`);
  const errors: string[] = [];
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
    const context = {
      command: "wkhtmltopdf", args: ["--quiet", "--disable-smart-shrinking", "/input.html", "/out.pdf"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal, memoryBudget,
      stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { errors.push(new TextDecoder().decode(bytes)); } },
    };
    const result = sdk ? await runWkhtmltopdf(context) : await createWkhtmltopdfCommand().execute(context);
    assert.equal(result.exitCode, 0, errors.join(""));
    assert.equal(errors.join(""), "");
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {
    await fs.destroy();
    assert.equal(memoryBudget.liveBytes, 0);
  }
}

// Boundary line semantics recorded with patched-Qt wkhtmltopdf 0.12.6.
// Positions use this renderer's 13pt line height and 9.5pt Courier cells.
for (const sdk of [false, true]) {
  for (const [name, text, firstIndent, secondIndent, leadingLines, trailingLines] of [
    ["plain", "AAAA\nBBBB", 0, 0, 0, 0],
    ["one leading space", " AAAA\nBBBB", 1, 0, 0, 0],
    ["four leading spaces", "    AAAA\nBBBB", 4, 0, 0, 0],
    ["interior indentation", "AAAA\n    BBBB", 0, 4, 0, 0],
    ["one opening newline", "\nAAAA\nBBBB", 0, 0, 0, 0],
    ["two opening newlines", "\n\nAAAA\nBBBB", 0, 0, 1, 0],
    ["three opening newlines", "\n\n\nAAAA\nBBBB", 0, 0, 2, 0],
    ["one terminal newline", "AAAA\nBBBB\n", 0, 0, 0, 0],
    ["two terminal newlines", "AAAA\nBBBB\n\n", 0, 0, 0, 1],
    ["three terminal newlines", "AAAA\nBBBB\n\n\n", 0, 0, 0, 2],
    ["combined boundaries", "\n\n    AAAA\n  BBBB\n\n", 4, 2, 1, 1],
    ["nested code", "<code>    AAAA\nBBBB\n\n</code>", 4, 0, 0, 1],
    ["CRLF normalization", "\r\n\r\nAAAA\r\nBBBB\r\n\r\n", 0, 0, 1, 1],
    ["terminal spaces occupy a line", "AAAA\nBBBB\n  ", 0, 0, 0, 1],
  ] as const) {
    test(`pre preserves ${name} through ${sdk ? "SDK" : "command"}`, async () => {
      const base = await render("AAAA\nBBBB", sdk);
      const actual = await render(text, sdk);
      for (const [letter, indent, lines] of [
        ["A", firstIndent, leadingLines],
        ["B", secondIndent, leadingLines],
        ["C", 0, leadingLines + trailingLines],
      ] as const) {
        const before = base.find(glyph => glyph.unicode === letter)!;
        const after = actual.find(glyph => glyph.unicode === letter)!;
        assert.ok(after, `missing ${letter} in published PDF`);
        assert.ok(Math.abs(after.matrix[4] - before.matrix[4] - indent * 5.7) < 0.001, `${letter} indentation`);
        assert.ok(Math.abs(before.baselineY - after.baselineY - lines * 13) < 0.001, `${letter} blank lines`);
      }
    });
  }
}
