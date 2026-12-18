import assert from "node:assert/strict";
import test from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { Budget } from "./budget.js";
import { convert } from "./fixtures.js";
import { evalSyncHtmlToMarkdown } from "./index.js";
import { settings } from "./options.js";
import { Parser } from "./parser.js";
import { Renderer } from "./render.js";
import { StoredRenderer } from "./stored-render.js";
import { StoredTree } from "./stored-tree.js";
import { TextStore } from "./stored-text.js";

const cases = [
  ["interior spaces", "<code>a  b</code>", "`a  b`"],
  ["boundary spaces", "<code> a  b </code>", "`  a  b  `"],
  ["only spaces", "<code>   </code>", "`   `"],
  ["prose and breaks", " before  <span> words </span><br><code>a  b</code><br> after  words ", "before words `a  b` after words"],
  ["nested formatting", "<strong><code> a  b </code></strong>", "**`  a  b  `**"],
  ["links", '<a href="/x"><code>a  b</code></a>', "[`a  b`](</x>)"],
  ["code line breaks", "<code>a\n\n b</code>", "`a   b`"],
  ["literal backticks", "<code>` a  b `</code>", "`` ` a  b ` ``"],
] as const;

for (const [name, body, content] of cases) for (const container of ["heading", "cell"] as const) {
  test(`${container} preserves code: ${name}`, async () => {
    const html = container === "heading" ? `<h1>${body}</h1>` : `<table><tr><th>${body}</th></tr></table>`;
    const expected = container === "heading" ? `# ${content}\n` : `| ${content} |\n| --- |\n`;
    const actual = await convert(html);
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stdout, expected);
    const budget = new Budget(actual.context, settings({})), parser = new Parser(budget);
    await parser.feed(html);
    assert.equal(await new Renderer(budget).document(await parser.finish()), expected);
    const sync = evalSyncHtmlToMarkdown(Buffer.from(html), []);
    if (sync !== undefined) assert.equal(sync, expected);
  });
}

for (const [body, expected] of [
  ["<p>before  words</p><p><code>a  b</code></p><p>after  words</p>", "before words `a  b` after words"],
  ["<ul><li><code>a  b</code></li><li>after  words</li></ul>", "- `a  b` - after words"],
  ["<blockquote><p><code>a  b</code></p><p>after  words</p></blockquote>", "> `a  b` after words"],
  ["<pre><code>a  b\nc  d</code></pre>", "`a  b c  d`"],
] as const) test(`table cell keeps nested blocks on one line: ${body}`, async () => {
  const result = await convert(`<table><tr><th>${body}</th></tr></table>`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, `| ${expected} |\n| --- |\n`);
});

for (const container of ["heading", "cell"] as const) test(`${container} charges preserved and escaped UTF-8 bytes`, async () => {
  const html = container === "heading" ? "<h1><code> é  | </code></h1>" : "<table><tr><th><code> é  | </code></th></tr></table>";
  const content = container === "heading" ? "`  é  |  `" : "`  é  \\|  `";
  const expected = container === "heading" ? `# ${content}\n` : `| ${content} |\n| --- |\n`;
  const limits = { maxOutputBytes: Buffer.byteLength(expected), maxTableCellBytes: Buffer.byteLength(content) };
  const exact = await convert(html, { limits });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, expected);
  for (const limit of container === "heading" ? ["maxOutputBytes"] as const : ["maxOutputBytes", "maxTableCellBytes"] as const) {
    const short = await convert(html, { limits: { ...limits, [limit]: limits[limit] - 1 } });
    assert.equal(short.exitCode, 1);
    assert.equal(short.stdout, "");
    assert.match(short.stderr, /rendered bytes limit exceeded/u);
  }
});

// Exercise the paged traversal directly so cancellation occurs after parsing.
test("single-line rendering charges proportional work and remains cancellable", async () => {
  const samples: number[] = [];
  for (const count of [2, 4, 8]) {
    const controller = new AbortController();
    const context = (await convert("", {}, { signal: controller.signal })).context;
    const budget = new Budget(context, settings({})), storage = new PagedStorage(context, 1);
    const text = new TextStore(storage, amount => { budget.work(amount); return budget.checkpoint(); });
    const tree = new StoredTree(storage, text);
    try {
      const root = await tree.create("root"), parser = new Parser(budget, tree.sink(root));
      await parser.feed("<h1><code>a  b</code></h1><table>" + "<tr><td> before  <code> a  b </code> after </td></tr>".repeat(count) + "</table>");
      await parser.finish();
      let work = 0;
      const charge = budget.work.bind(budget), checkpoint = budget.checkpoint.bind(budget);
      budget.work = amount => { work += amount; charge(amount); };
      let actual = "";
      for await (const chunk of text.chunks(await new StoredRenderer(tree, budget).document(root))) actual += chunk;
      assert.equal(actual, "# `a  b`\n\n|  |\n| --- |\n" + "| before `  a  b  ` after |\n".repeat(count));
      assert.ok(work > actual.length);
      samples.push(work);
      const reason = new Error("cancel single-line rendering");
      let remaining = count;
      budget.checkpoint = () => {
        if (--remaining === 0) controller.abort(reason);
        return checkpoint();
      };
      await assert.rejects(new StoredRenderer(tree, budget).document(root), error => error === reason);
    } finally { await storage.close(); }
  }
  for (let index = 1; index < samples.length; index++) {
    assert.ok(samples[index]! > samples[index - 1]!);
    assert.ok(samples[index]! < 2.5 * samples[index - 1]!, JSON.stringify(samples));
  }
});
