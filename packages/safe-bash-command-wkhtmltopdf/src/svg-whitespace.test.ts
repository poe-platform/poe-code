import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

async function render(text: string, sdk: boolean, args: string[]) {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(`<svg width="200" height="80"><text x="8" y="40">${text}</text></svg>`);
  const memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
  const release = memoryBudget.reserve(123);
  const diagnostics: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
    const context = {
      command: "wkhtmltopdf", fs, cwd: "/", env: {}, memoryBudget,
      signal: new AbortController().signal,
      args: ["--quiet", "--disable-smart-shrinking", ...args, "/input.html", "/out.pdf"],
      stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { diagnostics.push(bytes); } },
    };
    const result = sdk ? await runWkhtmltopdf(context) : await createWkhtmltopdfCommand().execute(context);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.equal(memoryBudget.liveBytes, 123);
    assert.equal(result.exitCode, 0, Buffer.concat(diagnostics).toString());
    assert.equal(diagnostics.length, 0);
    const document = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    assert.equal(document.pageCount, 1);
    return document.getPage(0).evaluateDisplayList().glyphs;
  } finally {
    await fs.destroy();
    release();
    assert.equal(memoryBudget.liveBytes, 0);
  }
}

// Native wkhtmltopdf 0.12.6 and SVG 1.1 default whitespace remove line
// breaks, replace tabs with spaces, and trim/collapse ASCII spaces.
// Compare glyph positions too: text extraction can hide repeated spaces.
for (const sdk of [false, true]) {
  for (const args of [[], ["--grayscale"], ["--zoom", "1.5"]]) {
    for (const [name, text, normalized] of [
      ["repeated spaces", "A  B", "A B"],
      ["tab", "A\tB", "A B"],
      ["newline", "A\nB", "AB"],
      ["CRLF", "A\r\nB", "AB"],
      ["indented lines", "\n    A\n    B\n", "A B"],
      ["ordinary", "A B", "A B"],
      ["joined", "AB", "AB"],
      ["boundary spaces", "   A B   ", "A B"],
      ["empty", "", ""],
      ["only spaces", "   ", ""],
      ["only whitespace", " \t\n\r\n ", ""],
      ["character references", "A&#9; &#10; B", "A B"],
    ] as const) {
      test(`SVG ${name} through ${sdk ? "SDK" : "command"} ${args.join(" ") || "default"}`, async () => {
        assert.deepEqual(await render(text, sdk, args), await render(normalized, sdk, args));
      });
    }

    test(`SVG preserves nonbreaking spaces through ${sdk ? "SDK" : "command"} ${args.join(" ") || "default"}`, async () => {
      const glyphs = await render(" \u00a0A\u00a0\u00a0B\u00a0 ", sdk, args);
      // The built-in PDF font encodes NBSP with its space glyph.
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), " A  B ");
      assert.deepEqual(glyphs, await render("\u00a0A\u00a0\u00a0B\u00a0", sdk, args));
    });
  }

  test(`SVG whitespace conversions retain output buffers through ${sdk ? "SDK" : "command"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
    const retained: { bytes: Uint8Array; snapshot: Uint8Array }[] = [];
    const command = createWkhtmltopdfCommand();
    try {
      for (const text of ["A\tB", "\t\n ", "A\nB", "\u4e2d"]) {
        const output: Uint8Array[] = [];
        const context = {
          command: "wkhtmltopdf", fs, cwd: "/", env: {}, memoryBudget,
          signal: new AbortController().signal,
          args: ["--quiet", "--disable-smart-shrinking", "-", "-"],
          stdin: toByteSource(`<svg width="200" height="80"><text x="8" y="40">${text}</text></svg>`),
          stdout: { async write(bytes: Uint8Array) {
            output.push(bytes);
            retained.push({ bytes, snapshot: bytes.slice() });
          } },
          stderr: { async write() {} },
        };
        const result = sdk ? await runWkhtmltopdf(context) : await command.execute(context);
        assert.equal(memoryBudget.liveBytes, 0);
        if (text === "\u4e2d") {
          assert.equal(result.exitCode, 1);
          assert.equal(output.length, 0);
        } else {
          assert.equal(result.exitCode, 0);
          assert.equal(PdfDocument.load(Buffer.concat(output)).pageCount, 1);
        }
        for (const { bytes, snapshot } of retained) assert.deepEqual(bytes, snapshot);
      }
    } finally {
      await fs.destroy();
    }
  });
}
