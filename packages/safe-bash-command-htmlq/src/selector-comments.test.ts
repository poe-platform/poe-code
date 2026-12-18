import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { TextStore } from "safe-bash-command-html-to-markdown/stored-text";
import { HtmlBudget, type HtmlOptions } from "./contracts.js";
import { DocumentStore } from "./document-store.js";
import { SelectorParser, selectHtml } from "./selectors.js";
import { parseStoredHtml } from "./stored-parser.js";
import { selectStoredHtml } from "./stored-selectors.js";
import { parseHtmlSync } from "./tree.js";
import { htmlqBytes } from "./index.js";

const input = '<div><p class="x" title="/*literal*/">A</p><p>B</p></div>';
const options = (): HtmlOptions => ({ signal: new AbortController().signal });
const cases = [
  ["p/**/.x", 1],
  ["div /*x*/ p", 2],
  ["p:nth-child(n/**/+1)", 2],
  ["p:nth-child(+/**/n)", 2],
  ["p:nth-child(1/**/)", 1],
  ["p:nth-child(n-/**/1)", 2],
  ["/**/p/* trailing", 2],
  ["p/* ) , .x */", 2],
  ["div/**/ p", 2],
  ["div /**/p", 2],
  ["div/**/>/**/p", 2],
  ["p/**/ .x", 0],
  ["p/**/,/**/div", 3],
  ["p:/**/not(/**/.x/**/)", 1],
  ["p[/**/class/**/=/**/x/**/]", 1],
  ["p[title='/*literal*/']", 1],
  ["p.\\/\\*literal\\*\\/", 0],
  ["p:nth-child(/**/2n/**/+/**/1/**/)", 1],
  ["p:nth-child(2147483647n/**/+1)", 1]
] as const;

test("CSS comments separate tokens without creating descendant combinators", () => {
  const root = parseHtmlSync(input, options());
  for (const [selector, count] of cases)
    assert.equal([...selectHtml(root, selector, options())].length, count, selector);
  for (const selector of ["p/**/p", ".x/**/y", "#/**/x", "p:nth-child(2/**/n)", "p:nth-child(1/**/2)", "p:nth-child(+/**/2n)", "p:nth-child(o/**/dd)", "p:nth-child/**/(n)", "p[class~/**/=x]"])
    assert.throws(() => selectHtml(root, selector, options()), { code: "E_SELECTOR" }, selector);
});

test("stored selection shares comment parsing and rejects incomplete programs before traversal", async () => {
  const fs = createMemoryFuseFileSystem(), settings = options();
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, ...settings }, 2);
  const tree = new DocumentStore(storage), text = new TextStore(storage);
  async function* source() { yield new TextEncoder().encode(input); }
  try {
    const root = await parseStoredHtml(source(), tree, text, storage, settings);
    for (const [selector, count] of cases.slice(0, 3)) {
      const actual = [];
      for await (const node of selectStoredHtml(root, selector, tree, text, storage, options())) actual.push(node);
      assert.equal(actual.length, count, selector);
    }
    const selector = "p, p/**/.x", budget = new HtmlBudget(options());
    new SelectorParser(selector, budget).list();
    const limits = { work: budget.snapshot().work - 1 };
    assert.throws(() => selectStoredHtml(root, selector, tree, text, storage, { ...options(), limits }), { code: "E_LIMIT", resource: "work" });
    assert.throws(() => selectStoredHtml(root, selector, tree, text, storage, { signal: AbortSignal.abort() }), { code: "E_CANCELLED" });
    const actual = [];
    for await (const node of selectStoredHtml(root, selector, tree, text, storage, options())) actual.push(node);
    assert.equal(actual.length, 2);
  } finally { await storage.close(); }
});

test("comment parsing and matching retain exact resource boundaries and cancellation", () => {
  const root = parseHtmlSync(input, options()), selector = "div /**/ p:nth-child(n/**/+1)";
  const settings = options(), budget = new HtmlBudget(settings);
  assert.equal([...selectHtml(root, selector, settings)].length, 2);
  const measured = budget.snapshot();
  for (const resource of ["work", "tokenBytes", "retainedBytes", "depth"] as const) {
    assert.equal([...selectHtml(root, selector, { ...options(), limits: { [resource]: measured[resource] } })].length, 2);
    assert.throws(() => [...selectHtml(root, selector, { ...options(), limits: { [resource]: measured[resource] - 1 } })], { code: "E_LIMIT", resource });
  }
  const plain = new HtmlBudget(options()), commented = new HtmlBudget(options());
  new SelectorParser("p.x", plain).list();
  new SelectorParser("p/*abc*/.x", commented).list();
  assert.equal(commented.snapshot().work - plain.snapshot().work, "/*abc*/".length);
  const controller = new AbortController(), interrupted = new HtmlBudget({ signal: controller.signal });
  const charge = interrupted.charge.bind(interrupted);
  interrupted.charge = (resource, amount) => {
    if (resource === "work" && interrupted.snapshot().work === 4) controller.abort();
    charge(resource, amount);
  };
  assert.throws(() => new SelectorParser("p/*abc*/.x", interrupted).list(), { code: "E_CANCELLED" });
  const compiled = new HtmlBudget(options());
  new SelectorParser("p, p/**/.x", compiled).list();
  assert.throws(() => selectHtml(root, "p, p/**/.x", { ...options(), limits: { work: compiled.snapshot().work - 1 } }), { code: "E_LIMIT", resource: "work" });
});

// htmlq 0.5.0 uses cssparser 0.27.2, whose parser skips Comment tokens.
test("htmlq text output accepts comments in compound, descendant, and nth selectors", async () => {
  for (const [selector, expected] of [["p/**/.x", "A\n"], ["div /*x*/ p", "A\nB\n"], ["p:nth-child(n/**/+1)", "A\nB\n"]] as const) {
    async function* source() { yield new TextEncoder().encode(input); }
    let output = "";
    for await (const chunk of htmlqBytes(source(), [selector, "-t"], options()))
      output += new TextDecoder().decode(chunk);
    assert.equal(output, expected, selector);
  }
});
