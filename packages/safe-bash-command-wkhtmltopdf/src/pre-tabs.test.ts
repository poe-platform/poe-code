import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

async function render(html: string, sdk: boolean, args: string[] = [], readWidth = 65536) {
  const fs = createMemoryFuseFileSystem();
  const memoryBudget = new PdfMemoryBudget(32 * 1024 * 1024);
  const input = new TextEncoder().encode(html);
  const errors: string[] = [];
  const read = fs.read.bind(fs);
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
    if (args.includes("--font-file")) {
      await writeFuseFile(fs, "/font.ttf", await readFile(new URL("./fixtures/cjk-font/regular.ttf", import.meta.url)));
    }
    fs.read = (ino, fh, offset, length, options) => read(ino, fh, offset, Math.min(length, readWidth), options);
    const context = {
      command: "wkhtmltopdf", args: ["--quiet", "--disable-smart-shrinking", ...args, "/input.html", "/out.pdf"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal, memoryBudget,
      stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { errors.push(new TextDecoder().decode(bytes)); } },
    };
    const result = sdk ? await runWkhtmltopdf(context) : await createWkhtmltopdfCommand().execute(context);
    assert.equal(result.exitCode, 0, errors.join(""));
    assert.equal(errors.join(""), "");
    fs.read = read;
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode !== " ");
  } finally {
    await fs.destroy();
    assert.equal(memoryBudget.liveBytes, 0);
  }
}

// CSS Text's initial tab-size is eight space advances, relative to each line.
// Patched Qt accepts tabs but does not provide the eight-column geometry oracle.
for (const sdk of [false, true]) {
  for (const [name, text, spaces] of [
    ...[0, 1, 4, 7, 8].map(column => [
      `column ${column}`, `${"A".repeat(column)}\tB`, `${"A".repeat(column)}${" ".repeat(8 - column % 8)}B`,
    ]),
    ["repeated tabs", "A\t\tB", `A${" ".repeat(15)}B`],
    ["decimal entity", "A&#9;B", "A       B"],
    ["hex entity", "A&#x9;B", "A       B"],
    ["span boundary", "AAAA<span>\t</span>B", "AAAA    B"],
    ["span text", "A<span>AA\tB</span>", "AAA     B"],
    ["line reset", "AAAA\tB\nA\tB", "AAAA    B\nA       B"],
    ["CRLF and boundary lines", "\r\n\r\nAAAA\tB\r\n\tB\r\n\r\n", "\n\nAAAA    B\n        B\n\n"],
    ["tab-only line", "A\n\t\nB", "A\n        \nB"],
    ["trailing tab", "A\t", "A       "],
  ] as const) {
    test(`pre tabs at ${name} use eight-space stops through ${sdk ? "SDK" : "command"}`, async () => {
      for (const zoom of [0.75, 1, 2]) {
        const args = ["--zoom", String(zoom)];
        const expected = await render(`<pre>${spaces}</pre><p>C</p>`, sdk, args);
        for (const readWidth of [1, 7, 65536]) {
          const actual = await render(`<pre>${text}</pre><p>C</p>`, sdk, args, readWidth);
          assert.deepEqual(actual.map(glyph => glyph.unicode), expected.map(glyph => glyph.unicode));
          for (const [index, glyph] of actual.entries()) {
            assert.ok(Math.abs(glyph.matrix[4] - expected[index]!.matrix[4]) < 0.002, `x at zoom ${zoom}, read width ${readWidth}`);
            assert.ok(Math.abs(glyph.baselineY - expected[index]!.baselineY) < 0.002, `y at zoom ${zoom}, read width ${readWidth}`);
          }
        }
      }
    });
  }

  test(`pre tabs measure the supplied proportional font through ${sdk ? "SDK" : "command"}`, async () => {
    const args = ["--font-file", "/font.ttf"];
    const [origin] = await render("<pre>A</pre>", sdk, args);
    const [indented] = await render("<pre> A</pre>", sdk, args);
    const spaceWidth = indented!.matrix[4] - origin!.matrix[4];
    for (const prefix of ["A", "AAAA", "AAAAAAAA", "中"]) {
      const control = await render(`<pre>${prefix}B</pre>`, sdk, args);
      const prefixWidth = control.at(-1)!.matrix[4] - origin!.matrix[4];
      const expected = origin!.matrix[4] + (Math.floor(prefixWidth / (8 * spaceWidth)) + 1) * 8 * spaceWidth;
      const actual = await render(`<pre>${prefix}\tB</pre>`, sdk, args);
      assert.ok(Math.abs(actual.at(-1)!.matrix[4] - expected) < 0.002, `${prefix} uses font advances`);
    }
  });

  test(`pre tab stops scale with CSS font size through ${sdk ? "SDK" : "command"}`, async () => {
    const actual = await render('<pre style="font-size:24px">AAAA\tB</pre>', sdk);
    assert.ok(Math.abs(actual.at(-1)!.matrix[4] - actual[0]!.matrix[4] - 8 * 18 * 0.6) < 0.002);
  });

  test(`zero-sized pre tabs remain hidden through ${sdk ? "SDK" : "command"}`, async () => {
    const actual = await render('<pre style="font-size:0">A\tB</pre><p>C</p>', sdk);
    assert.deepEqual(actual.map(glyph => glyph.unicode), ["C"]);
  });

  test(`paragraph tabs still collapse through ${sdk ? "SDK" : "command"}`, async () => {
    const actual = await render("<p>A\t\t<span>\tB</span></p>", sdk);
    const expected = await render("<p>A B</p>", sdk);
    assert.deepEqual(actual, expected);
  });
}
