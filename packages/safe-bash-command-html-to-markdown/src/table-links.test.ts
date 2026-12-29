import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { byteChunks, convert } from "./fixtures.js";
import { createHtmlToMarkdownCommand } from "./index.js";

for (const [label, rendered] of [
  ["Plain", "Plain"],
  ["<em>New</em> story", "*New* story"],
  ["<strong>Bold</strong>", "**Bold**"],
  ["<code>a  b</code>", "`a  b`"],
]) test(`table links preserve ${label}`, async () => {
  const link = '<a href="/story" title="Read more">';
  const expected = `| [Title](</story> "Read more") | [Value](</story> "Read more") |\n| --- | --- |\n| [${rendered}](</story> "Read more") | [Next](</story> "Read more") |\n`;
  for (const html of [
    `${link}<table><tr><th>Title</th><th>Value</th></tr><tr><td>${label}</td><td>Next</td></tr></table></a>`,
    `<table><tr><th>${link}Title</a></th><th>${link}Value</a></th></tr><tr><td>${link}${label}</a></td><td>${link}Next</a></td></tr></table>`,
  ]) for (const options of [{}, { limits: {} }]) for (const input of [html, byteChunks(html)]) {
    const result = await convert(input, options);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.deepEqual(await readFuseDirectory(result.context.fs, "/"), []);
  }
});

test("table links retain row groups, spans and alignment", async () => {
  const result = await convert('<a href="/a"> <div><table><thead><tr><th align="right" colspan="2">Title</th></tr></thead><tbody><tr><td rowspan="2">One</td><td>Two</td></tr><tr><td>Three</td></tr></tbody></table></div> </a>');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '| [Title](</a>) |  |\n| ---: | ---: |\n| [One](</a>) | [Two](</a>) |\n|  | [Three](</a>) |\n');
});

test("table links retain escaped titles across repeated command invocations", async () => {
  const command = createHtmlToMarkdownCommand();
  const html = '<a href="/é" title="Read &quot;this&quot;"><table><tr><th><code>a  b</code></th></tr></table></a>';
  const expected = '| [`a  b`](</é> "Read \\"this\\"") |\n| --- |\n';
  for (let invocation = 0; invocation < 2; invocation++) {
    const { context, cleanup } = await convert("");
    const stdout: Uint8Array[] = [];
    try {
      const result = await command.execute({ ...context, stdin: byteChunks(html), stdout: { write: async bytes => { stdout.push(new Uint8Array(bytes)); } } });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(stdout).toString(), expected);
    } finally { for (const callback of cleanup) await callback(); }
    assert.deepEqual(await readFuseDirectory(context.fs, "/"), []);
  }
  const exact = await convert(html, { limits: { maxOutputBytes: Buffer.byteLength(expected) } });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, expected);
  const short = await convert(html, { limits: { maxOutputBytes: Buffer.byteLength(expected) - 1 } });
  assert.equal(short.exitCode, 1);
  assert.equal(short.stdout, "");
  assert.match(short.stderr, /rendered bytes limit/);
  assert.deepEqual(await readFuseDirectory(short.context.fs, "/"), []);
});
