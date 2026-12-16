import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { Budget } from "./budget.js";
import { entities } from "./entities.js";
import { byteChunks, convert } from "./fixtures.js";
import { Parser } from "./parser.js";
import { settings } from "./options.js";

// Recorded HTML Living Standard character-reference results, including the
// attribute exception for legacy names followed by ASCII alphanumerics or '='.
const references = [
  ["&eacute; &alpha; &NotEqualTilde;", "é α ≂̸"],
  ["&eacute &copycat &amp= &alpha", "é ©cat &= &alpha"],
  ["&#128; &#x80; &#128 &#x80 &#0; &#xD800;", "€ € € € � �"],
  ["&amp; &lt; &unknown; &amp;lt;", "& < &unknown; &lt;"],
] as const;

for (const [input, expected] of references) test(`HTML character references: ${input}`, async () => {
  const context = (await convert("")).context;
  assert.equal(await entities(input, new Budget(context, settings({}))), expected);
  const parser = new Parser(new Budget(context, settings({})));
  for (const character of `<p>${input}</p>`) await parser.feed(character);
  const root = await parser.finish();
  assert.equal(root.children[0]!.children.map(node => node.text).join(""), expected);
});

test("command decodes ordinary HTML entities without changing its filesystem", async () => {
  const result = await convert(byteChunks("<p>Caf&eacute; &alpha; &copy &#128; &amp;</p>"));
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "Café α © € \\&\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseDirectory(result.context.fs, "/"), []);
});

test("attribute references preserve ambiguous ampersands and decode numeric references", async () => {
  const input = '<img alt="&eacute &copycat &amp= &#128" src="/caf&eacute;?a=1&copy=2">';
  const result = await convert(byteChunks(input));
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "![é \\&copycat \\&amp\\= €](</café?a=1&copy=2>)\n");
  assert.equal(result.stderr, "");
  const parser = new Parser(new Budget(result.context, settings({})));
  await parser.feed(input);
  assert.equal((await parser.finish()).children[0]!.attributes.get("alt"), "é &copycat &amp= €");
});

test("entity decoding respects text and attribute storage boundaries", async () => {
  const prefix = "x".repeat(4093);
  for (const html of [`<p>${prefix}&eacute; &#128</p>`, `<img alt="${prefix}&eacute; &#128">`]) {
    const result = await convert(byteChunks(html, 127));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, prefix + "é €\n");
    assert.equal(result.stderr, "");
  }
});
