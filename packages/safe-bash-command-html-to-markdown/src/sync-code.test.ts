import assert from "node:assert/strict";
import test from "node:test";
import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
import { convert } from "./fixtures.js";
import { evalSyncHtmlToMarkdown } from "./index.js";

const cases = [
  ["boundary spaces", "<p><code> a </code></p>", "`  a  `\n"],
  ["repeated spaces", "<p><code>a  b</code></p>", "`a  b`\n"],
  ["only spaces", "<p><code>   </code></p>", "`   `\n"],
  ["ordinary prose", "<p>a b</p>", "a b\n"],
] as const;

for (const [name, html, expected] of cases) test(`sync code whitespace: ${name}`, async () => {
  const main = await convert(html);
  assert.equal(main.exitCode, 0, main.stderr);
  assert.equal(main.stdout, expected);
  assert.equal(main.stderr, "");
  const input = Buffer.from(html);
  // Start with another cache entry, then repeat the same input.
  assert.equal(evalSyncHtmlToMarkdown(Buffer.from("<p>cache seed</p>"), []), "cache seed\n");
  for (let attempt = 0; attempt < 2; attempt++) {
    const sync = evalSyncHtmlToMarkdown(input, []);
    if (sync !== undefined) assert.equal(sync, main.stdout);
    if (name === "ordinary prose") assert.equal(sync, expected);
    assert.equal(syncCommandEvaluators.evalSyncHtmlToMarkdown!(input, []), sync);
  }
  const exact = await convert(html, { limits: { maxOutputBytes: Buffer.byteLength(expected) } });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, expected);
  const short = await convert(html, { limits: { maxOutputBytes: Buffer.byteLength(expected) - 1 } });
  assert.equal(short.exitCode, 1);
  assert.equal(short.stdout, "");
  assert.match(short.stderr, /rendered bytes limit exceeded/u);
});

test("sync admission keeps the byte and argument bounds before cache reuse", () => {
  const input = Buffer.from("<p>" + "x".repeat(8185) + "</p>");
  const expected = "x".repeat(8185) + "\n";
  assert.equal(evalSyncHtmlToMarkdown(input, []), expected);
  assert.equal(evalSyncHtmlToMarkdown(Buffer.concat([input, Buffer.from(" ")]), []), undefined);
  assert.equal(evalSyncHtmlToMarkdown(undefined, ["page"], () => input), expected);
  assert.equal(evalSyncHtmlToMarkdown(undefined, ["page"], () => Buffer.concat([input, Buffer.from(" ")])), undefined);
  assert.equal(evalSyncHtmlToMarkdown(input, Array<string>(6).fill("-")), expected);
  assert.equal(evalSyncHtmlToMarkdown(input, Array<string>(7).fill("-")), undefined);
});
