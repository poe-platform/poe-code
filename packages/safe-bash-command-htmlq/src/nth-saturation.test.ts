import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { TextStore } from "safe-bash-command-html-to-markdown/stored-text";
import { HtmlBudget, type HtmlOptions } from "./contracts.js";
import { DocumentStore } from "./document-store.js";
import { evalSyncHtmlq, htmlqBytes } from "./index.js";
import { SelectorParser, selectHtml } from "./selectors.js";
import { parseStoredHtml } from "./stored-parser.js";
import { selectStoredHtml } from "./stored-selectors.js";
import { parseHtmlSync } from "./tree.js";

const html = "<p>A</p><p>B</p>";
const selector = "p:nth-child(2147483648n+1)";
const options = (): HtmlOptions => ({ signal: new AbortController().signal });
async function* input() { yield new TextEncoder().encode(html); }

test("nth-child saturates overflowing integer tokens in streamed output", async () => {
  let output = "";
  for await (const chunk of htmlqBytes(input(), [selector, "-t"], options()))
    output += new TextDecoder().decode(chunk);
  assert.equal(output, "A\n");
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(html), [selector, "-t"]), "A\n");
});

test("nth integer tokens follow cssparser 0.27.2 signed and signless saturation", () => {
  // Recorded from the pinned tokenizer/nth rules; no native reference execution.
  const cases: readonly (readonly [string, number, number])[] = [
    ["2147483646n+1", 2147483646, 1],
    ["2147483647n+1", 2147483647, 1],
    ["2147483648n+1", 2147483647, 1],
    ["+2147483648n+1", 2147483647, 1],
    ["-2147483647n+1", -2147483647, 1],
    ["-2147483648n+1", -2147483648, 1],
    ["-2147483649n+1", -2147483648, 1],
    ["2147483648", 0, 2147483647],
    ["-2147483649", 0, -2147483648],
    ["n+2147483648", 1, 2147483647],
    ["n-2147483648", 1, -2147483648],
    ["n-2147483649", 1, -2147483648],
    ["n -2147483649", 1, -2147483648],
    ["n - 2147483649", 1, -2147483647],
    ["n- 2147483649", 1, -2147483647],
    ["n + 2147483648", 1, 2147483647],
    ["-n-2147483649", -1, -2147483648],
    ["2n-2147483649", 2, -2147483648],
    ["9".repeat(400) + "n+1", 2147483647, 1],
    ["-" + "9".repeat(400) + "n+1", -2147483648, 1],
    ["n-" + "9".repeat(400), 1, -2147483648]
  ];
  for (const [formula, a, b] of cases) {
    const program = new SelectorParser(`p:nth-child(${formula})`, new HtmlBudget(options())).list();
    assert.deepEqual(program[0]![0]!.tests[1], { kind: "pseudo", value: "nth-child", a, b }, formula);
  }
  const root = parseHtmlSync(html, options());
  for (const [formula, expected] of [
    ["2147483648n+1", ["A"]],
    ["-2147483649n+1", ["A"]],
    ["2147483648n-2147483646", ["A"]],
    ["-2147483649n+2147483648", []]
  ] as const)
    assert.deepEqual([...selectHtml(root, `p:nth-child(${formula})`, options())].map(node => node.children[0]!.data), expected, formula);
  for (const formula of ["2147483648.0n+1", "2147483648e0n+1", "2147483648 n+1", "n+2147483648.0", "n + -2147483649", "n-2147483649x", "n--2147483649"])
    assert.throws(() => selectHtml(root, `p:nth-child(${formula})`, options()), { code: "E_SELECTOR" }, formula);
});

test("saturated selectors retain exact resource boundaries and cancellation", () => {
  const root = parseHtmlSync(html, options());
  const settings = options(), budget = new HtmlBudget(settings);
  assert.equal([...selectHtml(root, selector, settings)].length, 1);
  const measured = budget.snapshot();
  for (const resource of ["work", "tokenBytes", "retainedBytes", "depth"] as const) {
    assert.equal([...selectHtml(root, selector, { ...options(), limits: { [resource]: measured[resource] } })].length, 1);
    assert.throws(() => [...selectHtml(root, selector, { ...options(), limits: { [resource]: measured[resource] - 1 } })], { code: "E_LIMIT", resource });
  }
  const inRange = options(), inRangeBudget = new HtmlBudget(inRange);
  assert.equal([...selectHtml(root, "p:nth-child(2147483647n+1)", inRange)].length, 1);
  assert.deepEqual(measured, inRangeBudget.snapshot());
  const controller = new AbortController(), interrupted = new HtmlBudget({ signal: controller.signal });
  const charge = interrupted.charge.bind(interrupted);
  interrupted.charge = (resource, amount) => {
    if (resource === "work" && interrupted.snapshot().work === 15) controller.abort();
    charge(resource, amount);
  };
  assert.throws(() => new SelectorParser(selector, interrupted).list(), { code: "E_CANCELLED" });
  const compiled = new HtmlBudget(options()), list = `p, ${selector}`;
  new SelectorParser(list, compiled).list();
  assert.throws(() => selectHtml(root, list, { ...options(), limits: { work: compiled.snapshot().work - 1 } }), { code: "E_LIMIT", resource: "work" });
});

test("stored selection saturates integers and rejects incomplete programs before traversal", async () => {
  const fs = createMemoryFuseFileSystem(), settings = options();
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, ...settings }, 2);
  const tree = new DocumentStore(storage), text = new TextStore(storage);
  try {
    const root = await parseStoredHtml(input(), tree, text, storage, settings);
    const selected = [];
    for await (const node of selectStoredHtml(root, selector, tree, text, storage, options())) selected.push(node);
    const first = [];
    for await (const node of selectStoredHtml(root, "p:first-child", tree, text, storage, options())) first.push(node);
    assert.equal(selected.length, 1);
    assert.deepEqual(selected, first);
    const compiled = new HtmlBudget(options()), list = `p, ${selector}`;
    new SelectorParser(list, compiled).list();
    assert.throws(() => selectStoredHtml(root, list, tree, text, storage, { ...options(), limits: { work: compiled.snapshot().work - 1 } }), { code: "E_LIMIT", resource: "work" });
    assert.throws(() => selectStoredHtml(root, selector, tree, text, storage, { signal: AbortSignal.abort() }), { code: "E_CANCELLED" });
  } finally { await storage.close(); }
});
