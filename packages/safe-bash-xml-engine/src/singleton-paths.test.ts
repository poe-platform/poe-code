import assert from "node:assert/strict";
import test from "node:test";
import { parseXml } from "@poe-code/safe-fs/core";
import { yieldTurn } from "safe-bash-contracts/yield";
import { evaluateScalar } from "./evaluate.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { parseQuery } from "./query.js";

for (const predicate of ['text()="alice"', 'missing']) {
  test(`unlimited nested ${predicate} work grows linearly`, async t => {
    const work: number[] = [];
    for (const size of [32, 64]) {
      const budget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
      let steps = 0;
      const tick = budget.tick;
      t.mock.method(budget, "tick", (count = 1) => { steps += count; return tick.call(budget, count); });
      const query = await parseQuery(`count(/r/a[${predicate}])`, budget);
      assert.equal(await evaluateScalar(query, parseXml(`<r>${'<a>alice</a>'.repeat(size)}</r>`), budget), predicate === 'missing' ? '0' : String(size));
      work.push(steps);
    }
    assert.ok(work[1]! < work[0]! * 2.5, `doubling input increased work from ${work[0]} to ${work[1]}`);
  });
}

for (const [source, expected, steps] of [
  ['count(/r/a[text()="alice"])', '1', 186],
  ['count(/r/a[missing])', '0', 138],
  ['count(/r/missing)', '0', 79],
  ['count(/r/a[1] | /r/a[1])', '1', 127]
] as const) test(`finite step boundary is preserved: ${source}`, async () => {
  for (const maxSteps of [steps - 1, steps]) {
    const budget = new XmlBudget(resolveXmlQueryLimits({ maxSteps }), new AbortController().signal, async () => {});
    const query = await parseQuery(source, budget);
    const result = evaluateScalar(query, parseXml('<r><a>alice</a><a>bob</a></r>'), budget);
    if (maxSteps === steps) assert.equal(await result, expected);
    else await assert.rejects(result, /maxSteps limit exceeded/);
    if (maxSteps === steps) assert.throws(() => budget.tick(), /maxSteps limit exceeded/);
  }
});

for (const [source, expected] of [
  ['string((/r/a[3] | /r/a[1])[1])', 'alice'],
  ['string(/r/a[3]/preceding-sibling::a[1])', 'bob'],
  ['string((/r/a[3]/preceding-sibling::a)[1])', 'alice'],
  ['count(/r/a[1] | /r/a[1])', '1'],
  ['count((/r/a)[position()>1])', '2'],
  ['count(/r/a[text()="alice"])', '2'],
  ['count(/r/a[missing]/text())', '0']
] as const) test(`unlimited path ordering and deduplication: ${source}`, async () => {
  const budget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
  assert.equal(await evaluateScalar(await parseQuery(source, budget), parseXml('<r><a>alice</a><a>bob</a><a>alice</a></r>'), budget), expected);
});

test("unlimited singleton paths still admit intermediate results", async () => {
  const budget = new XmlBudget(resolveXmlQueryLimits({ maxResults: 1 }), new AbortController().signal, async () => {});
  const query = await parseQuery('count(/r/a[text()="alice"])', budget);
  await assert.rejects(evaluateScalar(query, parseXml('<r><a>alice</a><a>alice</a></r>'), budget), /maxResults limit exceeded/);
});

for (const cancel of [false, true]) test(`nested singleton paths yield during evaluation, cancel=${cancel}`, async t => {
  const controller = new AbortController();
  let turns = 0;
  let observed = false;
  const budget = new XmlBudget(resolveXmlQueryLimits(), controller.signal, async signal => {
    turns++;
    const host = setImmediate(() => { observed = true; if (cancel) controller.abort(false); });
    t.after(() => clearImmediate(host));
    await yieldTurn(signal);
  });
  const query = await parseQuery('count(/r/a[text()="alice"])', budget);
  const root = parseXml(`<r>${'<a>alice</a>'.repeat(2048)}</r>`);
  const result = evaluateScalar(query, root, budget);
  if (cancel) await assert.rejects(result, error => error === false);
  else assert.equal(await result, '2048');
  assert.ok(turns > 0);
  assert.equal(observed, true);
});
