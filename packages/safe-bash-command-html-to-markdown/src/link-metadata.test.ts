import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { byteChunks, convert } from "./fixtures.js";

for (const [name, html, expected] of [
  ["titles", '<a href="/docs" title="Read &quot;this&quot; &amp; that">docs</a><img src="/logo.png" alt="logo" title="The logo">', '[docs](</docs> "Read \\"this\\" &amp; that")![logo](</logo.png> "The logo")\n'],
  ["document base", '<a href="../guide?q=1#top">guide</a><base href="https://example.test/docs/page.html"><img src="/logo.png" alt="logo">', '[guide](<https://example.test/guide?q=1#top>)![logo](<https://example.test/logo.png>)\n'],
  ["network references", '<a href="//example.test/docs">docs</a><img src="//cdn.test/logo.png" alt="logo">', '[docs](<//example.test/docs>)![logo](<//cdn.test/logo.png>)\n'],
  ["first base wins", '<base href="https://one.test/a/"><base href="https://two.test/"><a href="b">b</a>', '[b](<https://one.test/a/b>)\n'],
  ["unsafe base and destinations", '<base href="javascript:bad"><base href="https://ignored.test/"><a href="javascript:bad" title="bad">bad</a><a href="/ok">ok</a>', 'bad[ok](</ok>)\n'],
  ["existing absolute and relative links", '<a href="https://example.test/ok">ok</a><a href="../next">next</a>', '[ok](<https://example.test/ok>)[next](<../next>)\n'],
] as const) test(`link metadata: ${name}`, async () => {
  const result = await convert(byteChunks(html, 7));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
  assert.deepEqual(await readFuseDirectory(result.context.fs, "/"), []);
});

for (const [href, expected] of [
  ["", "https://example.test/a/page?old"],
  ["next", "https://example.test/a/next"],
  ["./next", "https://example.test/a/next"],
  ["../../next", "https://example.test/next"],
  ["%2e%2e/next", "https://example.test/next"],
  ["nested/..", "https://example.test/a/"],
  ["/one//two/../", "https://example.test/one//"],
  ["?new", "https://example.test/a/page?new"],
  ["#new", "https://example.test/a/page?old#new"],
  ["//cdn.test/x", "https://cdn.test/x"],
  ["http://other.test/x", "http://other.test/x"],
  ["mailto:reader@example.test", "mailto:reader@example.test"],
] as const) test(`base resolution: ${href}`, async () => {
  const result = await convert(`<base href="https://example.test/a/page?old#old"><a href="${href}">read</a>`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, `[read](<${expected}>)\n`);
});

test("long base paths and titles retain bounded output and cleanup", async () => {
  const result = await convert(`<base href="https://example.test/${"path/".repeat(1000)}"><a href="../next" title="${"title ".repeat(1000)}">read</a>`, { limits: { maxOutputBytes: 128 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /rendered bytes limit/u);
  assert.deepEqual(await readFuseDirectory(result.context.fs, "/"), []);
});
