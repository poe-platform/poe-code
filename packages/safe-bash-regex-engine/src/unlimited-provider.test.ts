import assert from "node:assert/strict";
import test from "node:test";
import { boundedRegexProviderLimits, createBoundedRegexProvider } from "./execution/bounded-provider.js";
import * as protocol from "./execution/protocol.js";

for (const limit of ["maxWorkers", "maxPatterns", "maxPatternBytes", "maxRows", "maxInputBytes", "maxResultBytes", "maxWork", "maxAllocationUnits", "maxStates", "maxMatchesPerLine", "maxTotalMatches"] as const) {
  test(`finite ${limit} cannot bypass provider execution`, () => {
    const provider = createBoundedRegexProvider({ [limit]: 1 });
    assert.equal(protocol.inProcessRegexProviders.has(provider), true);
    assert.equal(protocol.unlimitedRegexProviders.has(provider), false);
    assert.equal(protocol.unlimitedRegexProviders.has(createBoundedRegexProvider({ [limit]: Infinity })), true);
  });
}

test("only unlimited built-in providers permit bypassing provider execution", () => {
  assert.equal(protocol.unlimitedRegexProviders.has(createBoundedRegexProvider()), true);
  assert.equal(protocol.unlimitedRegexProviders.has({ createWorker() { assert.fail("unused"); } }), false);
});

test("VM accounting receives immutable validated provider limits", () => {
  const options = { maxInputBytes: 1, maxWork: 10 };
  const provider = createBoundedRegexProvider(options);
  options.maxWork = 100;
  const limits = boundedRegexProviderLimits.get(provider)!;
  assert.equal(limits.maxInputBytes, 1);
  assert.equal(limits.maxWork, 10);
  assert.equal(limits.maxResultBytes, Infinity);
  assert.equal(Object.isFrozen(limits), true);
  assert.equal(boundedRegexProviderLimits.has({ createWorker() { assert.fail("unused"); } }), false);
});
