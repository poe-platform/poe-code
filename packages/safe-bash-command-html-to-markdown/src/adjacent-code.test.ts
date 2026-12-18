import assert from "node:assert/strict";
import test from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { Budget } from "./budget.js";
import { convert } from "./fixtures.js";
import { settings } from "./options.js";
import { Parser } from "./parser.js";
import { Renderer } from "./render.js";
import { StoredRenderer } from "./stored-render.js";
import { TextStore } from "./stored-text.js";
import { StoredTree } from "./stored-tree.js";

const cases = [
  ["adjacent", "<code>a</code><code>b</code>", "`ab`\n"],
  ["transparent wrappers", "<span><code>a</code></span><span><code>b</code></span>", "`ab`\n"],
  ["empty sibling", "<code>a</code><code><span></span></code><code>b</code>", "`ab`\n"],
  ["different fences", "<code>a`</code><code>``b</code>", "````a```b````\n"],
  ["padded edges", "<code>`a</code><code>b`</code>", "`` `ab` ``\n"],
  ["space between siblings", "<code>a</code> <code>b</code>", "`a` `b`\n"],
  ["wrapped space", "<code>a</code><span> </span><code>b</code>", "`a` `b`\n"],
  ["raw children", "<code><span>a</span><br>b</code><code>c</code>", "`a bc`\n"],
  ["multibyte", "<code>é</code><code>😀</code>", "`é😀`\n"],
] as const;

for (const [name, html, expected] of cases) {
  test(`adjacent code: ${name}`, async () => {
    const actual = await convert(html);
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stdout, expected);
    const budget = new Budget(actual.context, settings({})), parser = new Parser(budget);
    await parser.feed(html);
    assert.equal(await new Renderer(budget).document(await parser.finish()), expected);
  });
}

for (const [html, bytes] of [
  ["<code>a</code><code>b</code>", 5],
  ["<code>a`</code><code>``b</code>", 14],
  ["<code>é</code><code>😀</code>", 9],
] as const) test(`adjacent code admits the complete output at ${bytes} bytes`, async () => {
  const exact = await convert(html, { limits: { maxOutputBytes: bytes } });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.bytes.length, bytes);
  const short = await convert(html, { limits: { maxOutputBytes: bytes - 1 } });
  assert.equal(short.exitCode, 1);
  assert.equal(short.stdout, "");
  assert.match(short.stderr, /limit exceeded/u);
});

test("adjacent code visits and charged work grow proportionally and remain cancellable", async () => {
  const samples: { reads: number; work: number; checkpoints: number }[] = [];
  for (const count of [2, 4, 8]) {
    const controller = new AbortController();
    const context = (await convert("", {}, { signal: controller.signal })).context;
    const budget = new Budget(context, settings({}));
    const storage = new PagedStorage(context, 1);
    const text = new TextStore(storage, work => { budget.work(work); return budget.checkpoint(); });
    const tree = new StoredTree(storage, text);
    try {
      const root = await tree.create("root"), parser = new Parser(budget, tree.sink(root));
      await parser.feed("<code>x</code>".repeat(count)); await parser.finish();
      let reads = 0, work = 0, checkpoints = 0;
      const read = tree.read.bind(tree), charge = budget.work.bind(budget), checkpoint = budget.checkpoint.bind(budget);
      tree.read = async id => { reads++; return read(id); };
      budget.work = amount => { work += amount; charge(amount); };
      budget.checkpoint = () => { checkpoints++; return checkpoint(); };
      let actual = "";
      for await (const chunk of text.chunks(await new StoredRenderer(tree, budget).document(root))) actual += chunk;
      assert.equal(actual, "`" + "x".repeat(count) + "`\n");
      samples.push({ reads, work, checkpoints });
      assert.ok(work >= count && checkpoints >= count);
      // Cancel during rendering of the already parsed tree, not while reading input.
      const reason = new Error("cancel adjacent code rendering");
      let remaining = count;
      budget.checkpoint = () => {
        if (--remaining === 0) controller.abort(reason);
        return checkpoint();
      };
      await assert.rejects(new StoredRenderer(tree, budget).document(root), error => error === reason);
    } finally { await storage.close(); }
  }
  for (let index = 1; index < samples.length; index++) {
    for (const metric of ["reads", "work", "checkpoints"] as const) {
      assert.ok(samples[index]![metric] > samples[index - 1]![metric], metric);
      assert.ok(samples[index]![metric] < 2.5 * samples[index - 1]![metric], `${metric}: ${JSON.stringify(samples)}`);
    }
  }
});
