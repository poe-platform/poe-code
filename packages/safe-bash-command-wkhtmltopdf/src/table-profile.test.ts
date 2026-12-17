import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { runWkhtmltopdf } from "./index.js";

async function render(html: string) {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/out.pdf", original);
  const errors: Uint8Array[] = [];
  const result = await runWkhtmltopdf({
    args: ["-", "/out.pdf"], fs, cwd: "/", signal: new AbortController().signal,
    stdin: toByteSource(html), stdout: { async write() {} },
    stderr: { async write(bytes) { errors.push(bytes); } },
  });
  const bytes = await readFuseFile(fs, "/out.pdf");
  if (result.exitCode) assert.deepEqual(bytes, original);
  return { result, bytes, errors: Buffer.concat(errors).toString() };
}

for (const cell of [
  '<td rowspan="2">Spanning</td>',
  '<td rowspan="0">Spanning</td>',
  ...["b", "strong", "i", "em", "u", "s", "strike", "del", "small", "big", "sub", "sup", "code", "pre", "font", "mark", "h1"].map(tag => `<td><span><${tag}>Styled</${tag}></span></td>`),
  '<td><span style="color:red">Styled</span></td>',
]) {
  test(`unsupported table content fails atomically: ${cell}`, async () => {
    const { result, errors } = await render(`<table><tr>${cell}<td>Neighbor</td></tr><tr><td>Next</td></tr></table>`);
    assert.equal(result.exitCode, 1);
    assert.match(errors, /UNSUPPORTED_CAPABILITY/);
  });
}

for (const style of ["widows:2", "orphans:2", "page-break-inside:avoid", "break-inside:avoid"]) {
  test(`unsupported pagination fails atomically: ${style}`, async () => {
    const { result, errors } = await render(`<div style="${style}">Content</div>`);
    assert.equal(result.exitCode, 1);
    assert.match(errors, /UNSUPPORTED_CAPABILITY/);
  });
}

test("plain table cells retain text, colspan, row order and neutral wrappers", async () => {
  const { result, errors, bytes } = await render('<table><tr><th colspan="2">Heading</th></tr><tr><td rowspan="1"><span>Left</span></td><td><p>Right</p></td></tr></table><p>After</p>');
  assert.equal(result.exitCode, 0, errors);
  const doc = PdfDocument.load(bytes);
  assert.equal(doc.pageCount, 1);
  assert.deepEqual(doc.getPage(0).extractText().trim().split(/\s+/), ["Heading", "Left", "Right", "After"]);
});
