import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

async function render(html: string, sdk: boolean, readWidth = 65536) {
  const fs = createMemoryFuseFileSystem();
  const memoryBudget = new PdfMemoryBudget(32 * 1024 * 1024);
  const input = new TextEncoder().encode(html);
  const errors: string[] = [];
  const read = fs.read.bind(fs);
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
    fs.read = (ino, fh, offset, length, options) => read(ino, fh, offset, Math.min(length, readWidth), options);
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
    fs.read = read;
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {
    await fs.destroy();
    assert.equal(memoryBudget.liveBytes, 0);
  }
}

// Line membership recorded with patched-Qt wkhtmltopdf 0.12.6.
for (const sdk of [false, true]) {
  for (const [name, content, width, tag, lines] of [
    ["named NBSP", "AAAA&nbsp;BBBB", 35, "p", 1],
    ["literal NBSP", "AAAA\u00a0BBBB", 35, "p", 1],
    ["decimal NBSP", "AAAA&#160;BBBB", 35, "p", 1],
    ["hex NBSP", "AAAA&#xA0;BBBB", 35, "p", 1],
    ["inline NBSP", "AAAA<span>&nbsp;</span>BBBB", 35, "p", 1],
    ["heading NBSP", "AAAA&nbsp;BBBB", 35, "h1", 1],
    ["wide NBSP", "AAAA&nbsp;BBBB", 200, "p", 1],
    ["space", "AAAA BBBB", 35, "p", 2],
    ["tab", "AAAA\tBBBB", 35, "p", 2],
    ["explicit break", "AAAA<br>BBBB", 35, "p", 2],
    ["wide space", "AAAA BBBB", 200, "p", 1],
    ["styled NBSP", 'AAAA<span style="color:red">&nbsp;BBBB</span>', 35, "p", 1],
    ["blockquote NBSP", "AAAA&nbsp;BBBB", 35, "blockquote", 1],
    ["list NBSP", "<li>AAAA&nbsp;BBBB</li>", 35, "ul", 1],
    ["source whitespace", "AAAA \t\r\n\f BBBB", 200, "p", 1],
  ] as const) {
    test(`${name} retains line membership through ${sdk ? "SDK" : "command"}`, async () => {
      for (const readWidth of [1, 7, 65536]) {
        const glyphs = await render(`<${tag} style="width:${width}px;font-size:16px">${content}</${tag}>`, sdk, readWidth);
        const letters = glyphs.filter(glyph => glyph.unicode === "A" || glyph.unicode === "B");
        assert.equal(letters.map(glyph => glyph.unicode).join(""), "AAAABBBB");
        assert.equal(new Set(letters.map(glyph => glyph.baselineY)).size, lines, `read width ${readWidth}`);
        if (lines === 1) assert.ok(letters[4]!.matrix[4] > letters[3]!.matrix[4]);
      }
    });
  }

  for (const tag of ["p", "h1", "blockquote"]) {
    test(`${tag} retains leading and repeated NBSP through ${sdk ? "SDK" : "command"}`, async () => {
      const plain = await render(`<${tag} style="font-size:16px">AAAA BBBB</${tag}>`, sdk);
      const padded = await render(`<${tag} style="font-size:16px">&nbsp;AAAA&nbsp;&nbsp;BBBB&nbsp;</${tag}>`, sdk);
      for (const [letter, spaces] of [["A", 1], ["B", 2]] as const) {
        const before = plain.find(glyph => glyph.unicode === letter)!;
        const after = padded.find(glyph => glyph.unicode === letter)!;
        assert.ok(Math.abs(after.matrix[4] - before.matrix[4] - spaces * 3.336) < 0.001, `${letter} spacing`);
      }
    });
  }

  for (const tag of ["p", "h1"]) {
    test(`${tag} containing only NBSP occupies a line through ${sdk ? "SDK" : "command"}`, async () => {
      const empty = await render(`<${tag}></${tag}><p>AAAA</p>`, sdk);
      const space = await render(`<${tag}>&nbsp;</${tag}><p>AAAA</p>`, sdk);
      assert.ok(space.find(glyph => glyph.unicode === "A")!.baselineY < empty.find(glyph => glyph.unicode === "A")!.baselineY);
    });
  }
}
