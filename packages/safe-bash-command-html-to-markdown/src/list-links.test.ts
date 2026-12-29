import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { byteChunks, convert } from "./fixtures.js";
import { createHtmlToMarkdownCommand } from "./index.js";

test("a link wrapping a list preserves its item markers", async () => {
  const result = await convert('<a href="/story" title="Read more"><ul><li>Plain</li><li>Next</li></ul></a>');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '- [Plain](</story> "Read more")\n- [Next](</story> "Read more")\n');
});

for (const [list, start] of [["ul", 0], ["ol", 1], ['ol start="3"', 3]] as const) {
  for (const [label, rendered] of [
    ["Plain", "Plain"],
    ["<em>New</em> story", "*New* story"],
    ["<strong>New</strong> story", "**New** story"],
    ["<code>a  b</code>", "`a  b`"],
  ]) test(`${list} retains linked ${label}`, async () => {
    const link = '<a href="/story" title="Read more">', end = list.split(" ")[0];
    const expected = `${start ? start + "." : "-"} [${rendered}](</story> "Read more")\n${start ? start + 1 + "." : "-"} [Next](</story> "Read more")\n`;
    for (const html of [
      `${link}<${list}><li>${label}</li><li>Next</li></${end}></a>`,
      `<${list}><li>${link}${label}</a></li><li>${link}Next</a></li></${end}>`,
    ]) for (const options of [{}, { limits: {} }]) for (const input of [html, byteChunks(html)]) {
      const result = await convert(input, options);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
    }
  });
}

for (const [name, html, expected] of [
  ["nested lists", '<a href="/a"><ul><li>Outer<ol start="3"><li><code>a  b</code></li></ol>Tail</li><li>Next</li></ul></a>', '- [Outer](</a>)\n\n  3. [`a  b`](</a>)\n\n  [Tail](</a>)\n- [Next](</a>)\n'],
  ["mixed blocks", '<a href="/a">Before<div><h2>Title</h2><ul><li><p>One</p><p>Two</p></li></ul></div>After</a>', '[Before](</a>)\n\n## [Title](</a>)\n\n- [One](</a>)\n\n  [Two](</a>)\n\n[After](</a>)\n'],
  ["explicit ordinals", '<a href="/a"><ol reversed start="3"><li>One</li><li value="8">Two</li></ol></a>', '- 3\\. [One](</a>)\n- 8\\. [Two](</a>)\n'],
  ["whitespace and empty items", '<a href="/a"> \n<ul> <li> </li> <li>Next</li> </ul> </a>', '- [](</a>)\n- [Next](</a>)\n'],
  ["base and title", '<base href="https://example.test/"><a href="story" title="Read &quot;this&quot;"><ul><li>One</li></ul></a>', '- [One](<https://example.test/story> "Read \\"this\\"")\n'],
] as const) test(`list link: ${name}`, async () => {
  const result = await convert(byteChunks(html));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
});

test("projected list links retain output limits and invocation isolation", async () => {
  const html = '<a href="/a"><ul><li><code>a  b</code></li><li>Next</li></ul></a>';
  const expected = '- [`a  b`](</a>)\n- [Next](</a>)\n';
  const size = Buffer.byteLength(expected);
  const exact = await convert(html, { limits: { maxOutputBytes: size } });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, expected);
  const short = await convert(html, { limits: { maxOutputBytes: size - 1 } });
  assert.equal(short.exitCode, 1);
  assert.equal(short.stdout, "");
  assert.match(short.stderr, /rendered bytes limit/);
  assert.deepEqual(await readFuseDirectory(short.context.fs, "/"), []);

  const command = createHtmlToMarkdownCommand(), output: Uint8Array[] = [];
  const context = { ...exact.context, stdout: { write: async (bytes: Uint8Array) => { output.push(new Uint8Array(bytes)); } } };
  for (let invocation = 0; invocation < 2; invocation++) {
    output.length = 0;
    assert.equal((await command.execute({ ...context, stdin: toByteSource(html) })).exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), expected);
    assert.deepEqual(await readFuseDirectory(context.fs, "/"), []);
  }
});
