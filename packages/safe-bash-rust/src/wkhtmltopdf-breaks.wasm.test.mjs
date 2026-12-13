import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

async function render(shell, html, options = "") {
  const input = Buffer.from(html);
  await writeFuseFile(shell.fs, "/input.html", input);
  const result = await shell.exec(`wkhtmltopdf ${options} /input.html /output.pdf`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/input.html")), input);
  assert.equal(shell._companion, null);
  return PdfDocument.load(await readFuseFile(shell.fs, "/output.pdf"));
}

for (const [tag, pitch] of [["p", 15], ["h1", 27], ["h2", 21.6], ["li", 15], ["blockquote", 14.5]]) {
  test(`wkhtmltopdf preserves explicit breaks and source whitespace in ${tag} glyph positions`, async () => {
    const shell = new RustWasmBash({ cwd: "/", forceNative: true });
    try {
      for (const [separator, breaks] of [["<br>", 1], ["<br/>", 1], ["<br><br>", 2], [" \n \t ", 0], [" ", 0]]) {
        const content = `<${tag}>FirstLine${separator}<span>SecondLine</span></${tag}>`;
        const doc = await render(shell, tag === "li" ? `<ul>${content}</ul>` : content);
        const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
        const first = glyphs.find(glyph => glyph.unicode === "F");
        const second = glyphs.find(glyph => glyph.unicode === "S");
        assert.ok(first && second);
        assert.ok(Math.abs(first.baselineY - second.baselineY - breaks * pitch) < 1e-6, `${tag} ${separator}: ${first.baselineY} / ${second.baselineY}`);
        assert.ok(doc.extractText().includes("FirstLine"));
        assert.ok(doc.extractText().includes("SecondLine"));
      }
    } finally {
      await shell.dispose();
    }
  });
}

test("wkhtmltopdf retains leading, trailing and blank-only breaks without adding source whitespace lines", async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const [html, delta] of [
      ["<p>FirstLine</p><p><br><br></p><p><br>SecondLine</p>", 87],
      ["<p>FirstLine<br></p><p>SecondLine</p>", 36],
      ["<p>FirstLine</p>\n<p> \n </p>\n<p>SecondLine</p>", 21],
      ["<p>FirstLine</p><ul><li><br>SecondLine</li></ul>", 36],
      ["<blockquote>FirstLine<div>SecondLine</div></blockquote>", 0],
      ["<pre>FirstLine\nSecondLine</pre>", 13],
    ]) {
      const doc = await render(shell, html);
      const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
      const first = glyphs.find(glyph => glyph.unicode === "F");
      const second = glyphs.find(glyph => glyph.unicode === "S");
      assert.ok(first && second);
      assert.equal(first.baselineY - second.baselineY, delta, html);
    }
  } finally {
    await shell.dispose();
  }
});

test("wkhtmltopdf wraps each hard line independently and paginates break-only blocks", async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    const doc = await render(shell, "<p>FirstLine a b<br>SecondLine</p>", "--page-width 130pt");
    const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
    const first = glyphs.find(glyph => glyph.unicode === "F");
    const second = glyphs.find(glyph => glyph.unicode === "S");
    assert.equal(first.baselineY - second.baselineY, 30);
    const pages = await render(shell, "<p>FirstLine</p><p><br><br></p><p>SecondLine</p>", "--page-height 140pt");
    assert.equal(pages.pageCount, 3);
    assert.ok(pages.getPage(0).extractText().includes("FirstLine"));
    assert.equal(pages.getPage(1).extractText().trim(), "");
    assert.ok(pages.getPage(2).extractText().includes("SecondLine"));
  } finally {
    await shell.dispose();
  }
});

test("wkhtmltopdf break layout preserves output on cancellation and resource failure", async () => {
  const input = Buffer.from("<title>Break layout</title><h1><a href='https://example.com/'>FirstLine<br>SecondLine</a></h1>");
  const prior = Buffer.from("prior output");
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    await writeFuseFile(shell.fs, "/input.html", input);
    await writeFuseFile(shell.fs, "/output.pdf", prior);
    const reason = new Error("cancelled layout");
    await assert.rejects(shell.exec("wkhtmltopdf /input.html /output.pdf", { signal: AbortSignal.abort(reason) }), error => error === reason);
    assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/output.pdf")), prior);
    const result = await shell.exec("wkhtmltopdf --copies 2147483647 /input.html /output.pdf");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output exceeds resource limits/);
    assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/output.pdf")), prior);
    assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/input.html")), input);
    const doc = await render(shell, input.toString());
    assert.equal(doc.getMetadata().title, "Break layout");
    const urls = await shell.exec("pdfinfo -url /output.pdf");
    assert.equal(urls.exitCode, 0, urls.stderr);
    assert.ok(urls.stdout.includes("https://example.com/"));
  } finally {
    await shell.dispose();
  }
});
