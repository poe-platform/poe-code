import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { Budget } from "./budget.js";
import { byteChunks, convert } from "./fixtures.js";
import { createHtmlToMarkdownCommand, evalSyncHtmlToMarkdown } from "./index.js";
import { settings } from "./options.js";
import { Parser } from "./parser.js";
import { Renderer } from "./render.js";

test("a link wrapping a blockquote preserves its paragraphs and quote markers", async () => {
  const result = await convert('<a href="/story" title="Read more"><blockquote><p>Plain</p><p>Next</p></blockquote></a>');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '> [Plain](</story> "Read more")\n>\n> [Next](</story> "Read more")\n');
});

for (const [label, rendered] of [
  ["Plain", "Plain"],
  ["<em>New</em> story", "*New* story"],
  ["<strong>Bold</strong>", "**Bold**"],
  ["<code>a  b</code>", "`a  b`"],
]) test(`blockquote links retain ${label}`, async () => {
  const link = '<a href="/story" title="Read &quot;more&quot; &amp; enjoy">';
  const suffix = '](</story> "Read \\"more\\" &amp; enjoy")';
  const expected = `> [${rendered}${suffix}\n>\n> [Next${suffix}\n`;
  for (const html of [
    `${link}<blockquote><p>${label}</p><p>Next</p></blockquote></a>`,
    `<blockquote><p>${link}${label}</a></p><p>${link}Next</a></p></blockquote>`,
  ]) for (const options of [{}, { limits: {} }]) {
    for (const input of [html, byteChunks(html), html]) {
      const result = await convert(input, options);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
      assert.deepEqual(await readFuseDirectory(result.context.fs, "/"), []);
    }
    const budget = new Budget((await convert("")).context, settings(options)), parser = new Parser(budget);
    await parser.feed(html);
    assert.equal(await new Renderer(budget).document(await parser.finish()), expected);
    for (let call = 0; call < 2; call++) {
      const sync = evalSyncHtmlToMarkdown(Buffer.from(html), []);
      if (sync !== undefined) assert.equal(sync, expected);
    }
  }
});

for (const [name, html, expected] of [
  ["nested quotes", '<a href="/a"><blockquote>Outer<blockquote>Inner</blockquote>After</blockquote></a>', '> [Outer](</a>)\n>\n> > [Inner](</a>)\n>\n> [After](</a>)\n'],
  ["heading in quote", '<a href="/a"><blockquote><h2>Title</h2><p>Text</p></blockquote></a>', '> ## [Title](</a>)\n>\n> [Text](</a>)\n'],
  ["nested wrapper", '<a href="/a"><div><blockquote><p>Text</p></blockquote></div></a>', '> [Text](</a>)\n'],
  ["surrounding text", '<a href="/a">before<blockquote>Quote</blockquote>after</a>', '[before](</a>)\n\n> [Quote](</a>)\n\n[after](</a>)\n'],
  ["ordinary inline link", '<p>before <a href="/a">read <em>more</em></a> after</p>', 'before [read *more*](</a>) after\n'],
  ["paragraph link", '<a href="/a"><p>one</p><p>two</p></a>', '[one](</a>)\n\n[two](</a>)\n'],
  ["blocked link", '<a href="javascript:x"><blockquote>Text</blockquote></a>', '> Text\n'],
] as const) test(`blockquote link control: ${name}`, async () => {
  const result = await convert(byteChunks(html));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
});

test("projected blockquote links support reuse, enforce output limits and clean up", async () => {
  const html = '<a href="/é" title="Read"><blockquote><p><code>a  b</code> 😀</p><p>Next</p></blockquote></a>';
  const expected = '> [`a  b` 😀](</é> "Read")\n>\n> [Next](</é> "Read")\n';
  const command = createHtmlToMarkdownCommand();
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
  const size = Buffer.byteLength(expected);
  const exact = await convert(byteChunks(html), { limits: { maxOutputBytes: size } });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, expected);
  const short = await convert(html, { limits: { maxOutputBytes: size - 1 } });
  assert.equal(short.exitCode, 1);
  assert.equal(short.stdout, "");
  assert.match(short.stderr, /rendered bytes limit/);
  assert.deepEqual(await readFuseDirectory(short.context.fs, "/"), []);
});
