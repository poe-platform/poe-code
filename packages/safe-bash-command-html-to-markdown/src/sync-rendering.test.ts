import assert from "node:assert/strict";
import test from "node:test";
import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
import { convert } from "./fixtures.js";
import { evalSyncHtmlToMarkdown } from "./index.js";

const cases = [
  ["adjacent emphasis", "<p><em>a</em><em>b</em></p>", "*ab*\n"],
  ["adjacent strong aliases", "<p><strong>a</strong><b>b</b></p>", "**ab**\n"],
  ["adjacent strike aliases", "<p><s>a</s><del>b</del></p>", "~~ab~~\n"],
  ["mixed emphasis", "<p><em>a</em><strong>b</strong></p>", "*a*__b__\n"],
  ["formatted pre text", "<pre><b>x</b></pre>", "```\nx\n```\n"],
  ["single emphasis", "<p><em>a</em></p>", "*a*\n"],
  ["plain pre text", "<pre>x</pre>", "```\nx\n```\n"],
  ["plain blocks", "<h1>Title</h1><p>a b</p>", "# Title\n\na b\n"],
] as const;

for (const [name, html, expected] of cases) test(`sync rendering agrees with the command: ${name}`, async () => {
  const main = await convert(html);
  assert.equal(main.exitCode, 0, main.stderr);
  assert.equal(main.stderr, "");
  assert.equal(main.stdout, expected);
  const input = Buffer.from(html);
  assert.equal(evalSyncHtmlToMarkdown(Buffer.from("<p>cache seed</p>"), []), "cache seed\n");
  for (let attempt = 0; attempt < 2; attempt++) {
    const sync = evalSyncHtmlToMarkdown(input, []);
    if (sync !== undefined) assert.equal(sync, expected);
    if (name === "plain blocks") assert.equal(sync, expected);
    assert.equal(syncCommandEvaluators.evalSyncHtmlToMarkdown!(input, []), sync);
    assert.equal(evalSyncHtmlToMarkdown(undefined, ["page.html"], () => input), sync);
  }
});

test("formatted fallback enforces its output limit without partial output", async () => {
  const html = "<p><em>a</em><em>b</em></p><pre><b>x</b></pre>";
  const expected = "*ab*\n\n```\nx\n```\n";
  const exact = await convert(html, { limits: { maxOutputBytes: Buffer.byteLength(expected) } });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, expected);
  assert.equal(exact.stderr, "");
  const short = await convert(html, { limits: { maxOutputBytes: Buffer.byteLength(expected) - 1 } });
  assert.equal(short.exitCode, 1);
  assert.equal(short.stdout, "");
  assert.match(short.stderr, /rendered bytes limit exceeded/u);
});
