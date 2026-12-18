import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import {
  HtmlBudget, evalSyncHtmlq, htmlq, htmlqBytes, parseHtmlSync, selectHtml,
  type HtmlOptions
} from "./index.js";
import { SelectorParser } from "./selectors.js";

const source = "<p>A</p><p>B</p>";
const input = new TextEncoder().encode(source);

test("nth-child decodes an escaped n identifier", async () => {
  const stdin = (async function* () {
    yield input;
  })();
  let output = "";
  for await (const chunk of htmlqBytes(stdin, ["p:nth-child(\\6e )", "-t"], {
    signal: new AbortController().signal
  })) output += new TextDecoder().decode(chunk);
  assert.equal(output, "A\nB\n");
});

// cssparser 0.27.2 nth.rs consumes decoded Ident/Dimension tokens, while
// coefficients and separate offsets must remain literal Number tokens.
test("nth identifiers and dimension units decode CSS escapes", () => {
  const doc = parseHtmlSync(source, { signal: new AbortController().signal });
  const cases = [
    ["\\6e ", 2], ["\\n", 2], ["\\00006E", 2],
    ["\\6e\r\n", 2], ["\\6f dd", 1], ["\\65ven", 1],
    ["2\\6e +1", 1], ["+2\\N", 1], ["-2\\6e +2", 1],
    ["+\\6e ", 2], ["-\\6e +2", 2], ["\\2dn+2", 2],
    ["\\6e -1", 2], ["\\6e- 1", 2], ["2\\6e-1", 1],
    ["2n\\2d\\31", 1], ["\\6e-\\31", 2],
    ["\\6e - 1", 2], ["\\6e + 1", 2],
    ["2147483647\\6e +1", 1], ["-2147483648\\6e +2", 1],
    ["2n + 1", 1], ["n- 1", 2], ["-n+2", 2], ["2", 1]
  ] as const;
  for (const [formula, expected] of cases) {
    const selector = `p:nth-child(${formula})`;
    assert.equal([...selectHtml(doc, selector, { signal: new AbortController().signal })].length,
      expected, selector);
  }
  for (const pseudo of ["nth-last-child", "nth-of-type", "nth-last-of-type"])
    assert.equal([...selectHtml(doc, `p:${pseudo}(\\6e )`,
      { signal: new AbortController().signal })].length, 2);
});

test("nth escapes cannot create numbers, delimiters, or invalid token boundaries", () => {
  for (const formula of [
    "\\31", "\\32n", "\\6e\\2b 1", "\\6e +\\31", "\\6e  -\\31",
    "\\6e\\20 +1", "\\6e\\)", "\\6e\\0", "\\6e\\110000",
    "\\6e\\d800", "\\6e\\", "\\6e\\\n", "\\6e\\\r", "\\6e\\\f",
    "2 \\6e", "+ \\6e", "\\6e + -1", "\\6e- +1", "\\6e- -1",
    "\\6e-1+1", "2\\2dn", "+\\6f dd", "-\\6f dd", "--n",
    "n+1n", "n+1.0", "2.0n", "2e0n", "1 2", "2 n", "n + -1"
  ] as const) {
    const selector = `p:nth-child(${formula})`;
    assert.throws(() => new SelectorParser(selector,
      new HtmlBudget({ signal: new AbortController().signal })).list(),
    { code: "E_SELECTOR" }, selector);
  }
});

test("sync and stored command selection accept escaped nth formulas", async () => {
  assert.equal(evalSyncHtmlq(input, ["p:nth-child(\\6e )", "-t"]), "A\nB\n");
  const fs = createMemoryFuseFileSystem();
  for (const [selector, expected] of [
    ["p:nth-child(\\6e )", "A\nB\n"],
    ["p:nth-child(\\65ven)", "B\n"],
    ["p:nth-last-child(2\\6e-1)", "B\n"]
  ] as const) {
    let output = "";
    const context = {
      command: "htmlq", args: [], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { yield input; })(),
      stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
    } as unknown as CommandContext;
    assert.equal((await htmlq(context, { selector, text: true })).exitCode, 0);
    assert.equal(output, expected, selector);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
  assert.equal(evalSyncHtmlq(input, ["p:nth-child(\\31)", "-t"]), undefined);
});

test("escaped nth compilation admits exact budgets and exposes no partial program on failure", () => {
  const selector = "p, p:nth-child(\\6e )";
  const budget = new HtmlBudget({ signal: new AbortController().signal });
  const expected = new SelectorParser(selector, budget).list();
  const counts = budget.snapshot();
  for (const resource of ["work", "tokenBytes", "retainedBytes"] as const) {
    assert.ok(counts[resource] > 0);
    const exact = new HtmlBudget({ signal: new AbortController().signal,
      limits: { [resource]: counts[resource] } });
    assert.deepEqual(new SelectorParser(selector, exact).list(), expected);
    let program;
    assert.throws(() => {
      const limited = new HtmlBudget({ signal: new AbortController().signal,
        limits: { [resource]: counts[resource] - 1 } });
      program = new SelectorParser(selector, limited).list();
    }, { code: "E_LIMIT", resource });
    assert.equal(program, undefined);
  }
});

test("escaped nth matching charges work without expanding large coefficients", () => {
  const doc = parseHtmlSync(source, { signal: new AbortController().signal });
  for (const selector of ["p:nth-child(\\6e )", "p:nth-child(2147483647\\6e +1)"]) {
    const options: HtmlOptions = { signal: new AbortController().signal };
    const expected = [...selectHtml(doc, selector, options)];
    const counts = new HtmlBudget(options).snapshot();
    assert.ok(counts.work < 200);
    for (const resource of ["work", "tokenBytes", "retainedBytes", "depth"] as const) {
      assert.deepEqual([...selectHtml(doc, selector, { signal: new AbortController().signal,
        limits: { [resource]: counts[resource] } })], expected);
      assert.throws(() => [...selectHtml(doc, selector, { signal: new AbortController().signal,
        limits: { [resource]: counts[resource] - 1 } })], { code: "E_LIMIT", resource });
    }
  }
});

test("nth escape scanning and subsequent matching observe cancellation", t => {
  const controller = new AbortController();
  const budget = new HtmlBudget({ signal: controller.signal });
  const parser = new SelectorParser("p:nth-child(\\6e )", budget);
  const take = parser.take;
  t.mock.method(parser, "take", function (this: SelectorParser) {
    if (this.peek() === "\\") controller.abort();
    return take.call(this);
  });
  assert.throws(() => parser.list(), { code: "E_CANCELLED" });

  const matching = new AbortController();
  const doc = parseHtmlSync(source, { signal: matching.signal });
  const selected = selectHtml(doc, "p:nth-child(\\6e )", { signal: matching.signal });
  assert.equal(selected.next().done, false);
  matching.abort();
  assert.throws(() => selected.next(), { code: "E_CANCELLED" });
});
