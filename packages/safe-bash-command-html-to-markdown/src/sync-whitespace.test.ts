import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlToMarkdown } from "./index.js";
import { convert } from "./fixtures.js";

for (const [name, space] of [["NBSP", "\u00a0"], ["em space", "\u2003"], ["embedded BOM", "\ufeff"]] as const) {
  for (const [position, html, expected] of [
    ["paragraph edges", `<p>${space}x${space}</p>`, `${space}x${space}\n`],
    ["between blocks", `<p>x</p>${space}<p>y</p>`, `x\n\n${space}\n\ny\n`],
    ["plain inline", `a${space}b${space}`, `a${space}b${space}\n`],
  ] as const) test(`sync preserves ${name} at ${position}, including repeated calls`, async () => {
    for (let call = 0; call < 2; call++) {
      const shortcut = evalSyncHtmlToMarkdown(Buffer.from(html), []);
      if (shortcut !== undefined) assert.equal(shortcut, expected);
    }
    const result = await convert(html);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    const bytes = Buffer.byteLength(expected);
    const exact = await convert(html, { limits: { maxOutputBytes: bytes } });
    assert.equal(exact.exitCode, 0, exact.stderr);
    assert.equal(exact.stdout, expected);
    const rejected = await convert(html, { limits: { maxOutputBytes: bytes - 1 } });
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.match(rejected.stderr, /limit exceeded/);
  });
}

test("sync keeps ASCII normalization and bounded cache admission", async () => {
  const html = " \t\n<p>  a  b  </p>\r\f ";
  for (let call = 0; call < 2; call++) assert.equal(evalSyncHtmlToMarkdown(Buffer.from(html), []), "a b\n");
  assert.equal((await convert(html)).stdout, "a b\n");
  const boundary = Buffer.from("<p>x</p>" + " ".repeat(8184));
  assert.equal(evalSyncHtmlToMarkdown(boundary, []), "x\n");
  assert.equal(evalSyncHtmlToMarkdown(Buffer.concat([boundary, Buffer.from(" ")]), []), undefined);
  assert.equal(evalSyncHtmlToMarkdown(undefined, ["page"], () => boundary), "x\n");
  assert.equal(evalSyncHtmlToMarkdown(undefined, ["page"], () => Buffer.alloc(8193, 32)), undefined);
  assert.equal(evalSyncHtmlToMarkdown(Buffer.from("<p>x</p>"), Array(7).fill("-")), undefined);
});
