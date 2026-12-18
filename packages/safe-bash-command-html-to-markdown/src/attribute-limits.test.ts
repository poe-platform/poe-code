import assert from "node:assert/strict";
import test from "node:test";
import { Budget } from "./budget.js";
import { convert, byteChunks } from "./fixtures.js";
import { settings } from "./options.js";
import { Parser } from "./parser.js";
import { Renderer } from "./render.js";

const ignored = [
  '<p>x</p>',
  '<p title="123456789">x</p>',
  '<p data-note="&amp;&amp;&amp;&amp;&amp;&amp;&amp;&amp;&amp;">x</p>',
  '<p href="123456789" alt="123456789" class="123456789">x</p>',
  '<script src="123456789" title="123456789">ignored</script><p>x</p>',
  '<style class="123456789" title="123456789">ignored</style><p>x</p>',
  '<p TITLE="123456789" title="another ignored value">x</p>',
];

for (const html of ignored) test(`discarded attributes do not consume output bytes: ${html}`, async () => {
  const result = await convert(byteChunks(html), { limits: { maxOutputBytes: 8 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x\n");
  const budget = new Budget(result.context, settings({ limits: { maxOutputBytes: 8 } }));
  const parser = new Parser(budget);
  for (const character of html) await parser.feed(character);
  const root = await parser.finish();
  assert.equal(await new Renderer(budget).document(root), "x\n");
  assert.equal(root.children[0]!.attributes.size, 0, "unused values must not be retained");
});

for (const html of [
  '<a href="/a b c">x</a>',
  '<img src="/x" alt="[[[[[[">',
  '<a href="/x" title="&quot;&quot;&quot;&quot;&quot;&quot;">x</a>',
]) test(`escaped retained attributes still enforce output bytes: ${html}`, async () => {
  const result = await convert(html, { limits: { maxOutputBytes: 8 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /limit exceeded/u);
  assert.equal(result.stdout, "");
  const budget = new Budget(result.context, settings({ limits: { maxOutputBytes: 8 } }));
  const parser = new Parser(budget);
  await parser.feed(html);
  await assert.rejects(new Renderer(budget).document(await parser.finish()), /limit exceeded/u);
});

test("retained duplicate attributes keep the first value without decoding the second", async () => {
  const html = '<a HREF="/x" href="&amp;'.concat('123456789'.repeat(20), '">x</a>');
  const result = await convert(html, { limits: { maxOutputBytes: 10 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "[x](</x>)\n");
  const budget = new Budget(result.context, settings({ limits: { maxOutputBytes: 10 } }));
  const parser = new Parser(budget);
  await parser.feed(html);
  assert.equal(await new Renderer(budget).document(await parser.finish()), result.stdout);
});

for (const value of ["xy", "é"]) for (const delta of [-1, 0, 1]) test(`ignored attribute token bytes: ${value}, ${delta}`, async () => {
  const tag = `<p title="${value}">`, maximum = Buffer.byteLength(tag) + delta;
  const result = await convert(byteChunks(tag + "x</p>"), { limits: { maxTokenBytes: maximum, maxOutputBytes: 8 } });
  assert.equal(result.exitCode, delta < 0 ? 1 : 0, result.stderr);
  if (delta < 0) assert.match(result.stderr, /token bytes limit exceeded/u);
  else assert.equal(result.stdout, "x\n");
  const budget = new Budget(result.context, settings({ limits: { maxTokenBytes: maximum, maxOutputBytes: 8 } }));
  const parser = new Parser(budget);
  if (delta < 0) await assert.rejects(parser.feed(tag), /token bytes limit exceeded/u);
  else { await parser.feed(tag + "x</p>"); assert.equal(await new Renderer(budget).document(await parser.finish()), "x\n"); }
});

for (const limits of [
  { maxInputBytes: 16 }, { maxAttributes: 1 }, { maxWorkUnits: 16 },
]) test(`ignored attributes retain parsing admission: ${JSON.stringify(limits)}`, async () => {
  const result = await convert('<script title="123456789" data-note="ignored">ignored</script>', { limits });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /limit exceeded/u);
});

test("ignored attributes still observe cancellation while scanning", async () => {
  const controller = new AbortController(), reason = new Error("stop scanning");
  const input = { async *[Symbol.asyncIterator]() {
    yield Buffer.from('<script title="');
    controller.abort(reason);
    yield Buffer.from('123456789">ignored</script>');
  } };
  await assert.rejects(convert(input, { limits: { maxOutputBytes: 8 } }, { signal: controller.signal }), error => error === reason);
});
