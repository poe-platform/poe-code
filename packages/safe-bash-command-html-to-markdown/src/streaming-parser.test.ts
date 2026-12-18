import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { StoredTree } from "./stored-tree.js";
import { TextStore } from "./stored-text.js";
import { Inputs } from "./input.js";
import { Budget } from "./budget.js";
import { settings } from "./options.js";
import { Parser, type HtmlEvent, type HtmlNode } from "./parser.js";

function commandContext(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    command: "html-to-markdown", args: [], env: {}, cwd: "/",
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { write() { throw new Error("unexpected stdout"); } },
    stderr: { write() { throw new Error("unexpected stderr"); } },
    signal: new AbortController().signal, ...overrides,
  };
}

function budget(signal = new AbortController().signal): Budget {
  return new Budget(commandContext({ signal }), settings({}));
}

function treeSink() {
  const root: HtmlNode = { tag: "root", attributes: new Map(), children: [] };
  const stack = [root];
  return { root, write(event: HtmlEvent) {
    if (event.type === "close") { assert.equal(stack.pop()!.tag, event.tag); return; }
    const node: HtmlNode = event.type === "text"
      ? { tag: "text", attributes: new Map(), children: [], text: event.text }
      : { tag: event.tag, attributes: event.attributes, children: [] };
    stack.at(-1)!.children.push(node);
    if (event.type === "open") stack.push(node);
  } };
}

for (const html of [
  '<p>one<p>two</div><ul><li>a<li>b</ul>tail',
  '<table><tr><td>a<td>b<tr><th>c</table>',
  '<a href="/a">one<a href="/b">two</a><img alt="x"/><br>',
  '<textarea>a &amp; b</textarea/><xmp>&amp;</xmp><plaintext>tail <b>',
  '<script>hidden</script><style>hidden</style><!-- hidden --><div><b>open',
  '<p title="a&amp;b">é😀 &amp; &unknown; < broken</p>',
]) test(`event parsing preserves tree recovery: ${html}`, async () => {
  const sink = treeSink();
  const streamed = new Parser(budget(), sink.write);
  const buffered = new Parser(budget());
  for (const character of html) { await streamed.feed(character); await buffered.feed(character); }
  await streamed.finish();
  assert.deepEqual(sink.root, await buffered.finish());
  assert.deepEqual(streamed.root.children, []);
});

test("flat generated documents retain no completed nodes or text", async () => {
  let opens = 0, closes = 0, bytes = 0;
  const parser = new Parser(budget(), event => {
    if (event.type === "open") opens++;
    else if (event.type === "close") closes++;
    else bytes += event.text.length;
  });
  const chunk = "<p>" + "x".repeat(4096) + "</p>";
  for (let index = 0; index < 100; index++) {
    await parser.feed(chunk);
    assert.equal(parser.root.children.length, 0);
  }
  await parser.finish();
  assert.equal(opens, 100); assert.equal(closes, 100); assert.equal(bytes, 409600);
});

test("event sinks are awaited before the parser advances", async () => {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const events: string[] = [];
  const parser = new Parser(budget(), async event => {
    events.push(event.type);
    if (event.type === "open") { entered(); await gate; }
  });
  const feeding = parser.feed("<p>text</p>");
  await waiting;
  assert.deepEqual(events, ["open"]);
  release(); await feeding; await parser.finish();
  assert.deepEqual(events, ["open", "text", "close"]);
});

test("sink failures stop event delivery and preserve their identity", async () => {
  const failure = new Error("sink failure");
  let delivered = 0;
  const parser = new Parser(budget(), () => { delivered++; throw failure; });
  await assert.rejects(parser.feed("<p>text</p><p>later</p>"), error => error === failure);
  assert.equal(delivered, 1);
});

test("cancellation while a sink is pending prevents subsequent events", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled");
  let delivered = 0;
  const parser = new Parser(budget(controller.signal), async () => {
    delivered++; await Promise.resolve(); controller.abort(reason);
  });
  await assert.rejects(parser.feed("<p>text</p>"), error => error === reason);
  assert.equal(delivered, 1);
});

test("injected filesystem input streams events without payload reads", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", new TextEncoder().encode("<p>" + "x".repeat(10000) + "</p>"));
  const context = commandContext({ fs: fs });
  const inputs = new Inputs(context, budget(context.signal));
  let textBytes = 0, maximum = 0;
  try {
    const root = await inputs.document("/input.html", event => {
      if (event.type === "text") { textBytes += event.text.length; maximum = Math.max(maximum, event.text.length); }
    });
    assert.equal(root.children.length, 0);
    assert.equal(textBytes, 10000); assert.ok(maximum <= 4096);
  } finally { await inputs.close(); }
});

test("reused producer chunks remain correct and stop at a pending event sink", async () => {
  const bytes = new TextEncoder().encode("<p>aaaa</p>");
  let produced = 0, closed = 0, release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const stdin = { async *[Symbol.asyncIterator]() {
    try {
      for (let index = 0; index < 20; index++) {
        bytes.fill(97 + index, 3, 7); produced++; yield bytes;
      }
    } finally { closed++; bytes.fill(0); }
  } };
  const context = commandContext({ stdin });
  const inputs = new Inputs(context, budget(context.signal));
  const text: string[] = [];
  try {
    const consuming = inputs.document("-", async event => {
      if (event.type === "text") {
        text.push(event.text);
        if (text.length === 1) { entered(); await gate; }
      }
    });
    await waiting;
    assert.equal(produced, 1);
    release(); await consuming;
    assert.deepEqual(text, Array.from({ length: 20 }, (_, index) => String.fromCharCode(97 + index).repeat(4)));
  } finally { release(); await inputs.close(); }
  assert.equal(closed, 1);
});

test("input cursor closes once when the event writer rejects", async () => {
  const failure = new Error("writer rejected");
  let closed = 0;
  const stdin = { async *[Symbol.asyncIterator]() {
    try { yield new TextEncoder().encode("<p>text</p>"); throw new Error("read too far"); }
    finally { closed++; }
  } };
  const context = commandContext({ stdin });
  const inputs = new Inputs(context, budget(context.signal));
  try { await assert.rejects(inputs.document("-", () => { throw failure; }), error => error === failure); }
  finally { await inputs.close(); }
  assert.equal(closed, 1);
});

for (const mode of ["tree", "event"] as const) {
  for (const depth of [8, 16, 32]) test(`${mode}: unmatched closes charge every ancestor visit at depth ${depth}`, async t => {
    const allowance = budget();
    const parser = new Parser(allowance, mode === "event" ? () => {} : undefined);
    await parser.feed("<div>".repeat(depth));
    let visits = 0, charged = 0;
    for (const node of parser["stack"].slice(1)) {
      Object.defineProperty(node, "tag", { get() { visits++; return "div"; } });
    }
    const work = allowance.work.bind(allowance);
    t.mock.method(allowance, "work", (amount: number) => { work(amount); charged += amount; });
    const checkpoints = t.mock.method(allowance, "checkpoint");
    await parser.feed("</x>".repeat(depth));
    assert.equal(visits, depth * depth);
    assert.equal(charged, 8 * depth + visits);
    assert.ok(checkpoints.mock.callCount() >= visits);
  });

  test(`${mode}: a finite work budget stops before excess ancestor visits`, async t => {
    const allowance = new Budget(commandContext(), settings({ limits: { maxWorkUnits: 10000 } }));
    let used = 0, visits = 0;
    const work = allowance.work.bind(allowance);
    t.mock.method(allowance, "work", (amount: number) => { work(amount); used += amount; });
    const parser = new Parser(allowance, mode === "event" ? () => {} : undefined);
    await parser.feed("<div>".repeat(8));
    for (const node of parser["stack"].slice(1)) {
      Object.defineProperty(node, "tag", { get() { visits++; return "div"; } });
    }
    allowance.work(10000 - used - 8 - 3);
    await assert.rejects(parser.feed("</x>"), { code: "EFBIG", message: "EFBIG: html-to-markdown work limit exceeded" });
    assert.equal(visits, 3);
    assert.equal(used, 10000);
  });

  test(`${mode}: ancestor lookup awaits cancellation checkpoints and preserves the abort reason`, async t => {
    const controller = new AbortController(), reason = new Error("stop ancestor lookup");
    const allowance = budget(controller.signal);
    const parser = new Parser(allowance, mode === "event" ? () => {} : undefined);
    await parser.feed("<div>".repeat(8));
    let visits = 0;
    for (const node of parser["stack"].slice(1)) {
      Object.defineProperty(node, "tag", { get() { visits++; return "div"; } });
    }
    const checkpoint = allowance.checkpoint.bind(allowance);
    t.mock.method(allowance, "checkpoint", async () => {
      if (visits === 2) { await Promise.resolve(); controller.abort(reason); }
      await checkpoint();
    });
    await assert.rejects(parser.feed("</x>"), error => error === reason);
    assert.equal(visits, 2);
  });

  test(`${mode}: matched and mismatched closes preserve repaired nesting`, async () => {
    const sink = treeSink();
    const parser = new Parser(budget(), mode === "event" ? sink.write : undefined);
    await parser.feed("<div><b>one</x></b><i>two</div>three</i>");
    const root = await parser.finish();
    const expected = {
      tag: "root", attributes: new Map(), children: [
        { tag: "div", attributes: new Map(), children: [
          { tag: "b", attributes: new Map(), children: [{ tag: "text", attributes: new Map(), children: [], text: "one" }] },
          { tag: "i", attributes: new Map(), children: [{ tag: "text", attributes: new Map(), children: [], text: "two" }] },
        ] },
        { tag: "text", attributes: new Map(), children: [], text: "three" },
      ],
    };
    assert.deepEqual(mode === "event" ? sink.root : root, expected);
    if (mode === "event") assert.deepEqual(root.children, []);
  });
}

const yieldingInputs = [
  ["comment", "<!--" + "x".repeat(4096) + "-->"],
  ["discarded script", "<script>" + "x".repeat(4096) + "</script>"],
  ["clean tags", "<br>".repeat(4096 / 4)],
  ["ordinary text", "x".repeat(4096)],
] as const;

for (const mode of ["tree", "event"] as const) {
  for (const [name, html] of yieldingInputs) {
    test(`${mode}: ${name} yields to scheduled cancellation within one work interval`, async t => {
      const controller = new AbortController(), reason = new Error("stop parsing");
      const allowance = budget(controller.signal);
      let charged = 0, chargedAtAbort = 0, events = 0, eventsAtAbort = 0;
      const work = allowance.work.bind(allowance);
      t.mock.method(allowance, "work", (amount: number) => { work(amount); charged += amount; });
      const parser = new Parser(allowance, mode === "event" ? () => { events++; } : undefined);
      const pending = setImmediate(() => {
        chargedAtAbort = charged; eventsAtAbort = events; controller.abort(reason);
      });
      try {
        await assert.rejects(parser.feed(html), error => error === reason);
        assert.ok(chargedAtAbort >= 4096 && chargedAtAbort <= 4098, `charged ${chargedAtAbort} work units before yielding`);
        assert.equal(charged, chargedAtAbort);
        assert.equal(events, eventsAtAbort);
        if (mode === "event" || name === "comment" || name === "discarded script") {
          assert.deepEqual(parser.root.children, []);
        }
      } finally { clearImmediate(pending); }
    });

    test(`${mode}: ${name} respects a finite work budget`, async () => {
      const allowance = new Budget(commandContext(), settings({ limits: { maxWorkUnits: 4095 } }));
      const parser = new Parser(allowance, mode === "event" ? () => {} : undefined);
      await assert.rejects(parser.feed(html), { code: "EFBIG", message: "EFBIG: html-to-markdown work limit exceeded" });
    });
  }
}

test("Inputs preserves parser cancellation while input and event storage are cleaned up", async t => {
  const controller = new AbortController(), reason = new Error("cancel input parser");
  let reads = 0, closed = 0;
  const stdin = { [Symbol.asyncIterator]() { return {
    async next() {
      if (++reads > 1) throw new Error("read after cancellation");
      return { done: false, value: new TextEncoder().encode("<!--" + "x".repeat(4096) + "-->") };
    },
    async return(): Promise<IteratorResult<Uint8Array>> { closed++; throw new Error("source cleanup failed"); },
  }; } };
  const context = commandContext({ stdin, signal: controller.signal });
  const allowance = new Budget(context, settings({}));
  const inputs = new Inputs(context, allowance), storage = new PagedStorage(context, 1);
  const tree = new StoredTree(storage, new TextStore(storage));
  const root = await tree.create("root");
  await storage.prepare();
  const release = t.mock.method(context.fs, "release");
  const parser = new Parser(allowance, tree.sink(root));
  const pending = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(inputs.document("-", parser), error => error === reason);
  } finally {
    clearImmediate(pending);
    inputs.preservePrimaryFailure();
    await inputs.close();
    await inputs.close();
    await storage.close();
    await storage.close();
  }
  assert.equal(release.mock.callCount(), 1);
  assert.equal(controller.signal.reason, reason);
  assert.equal(reads, 1);
  assert.equal(closed, 1);
});
