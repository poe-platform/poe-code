import assert from "node:assert/strict";
import { basename } from "node:path";

export function validateRuntimeCoverage(groups) {
  assert.equal(new Set(groups.map(group => group.name)).size, groups.length, "duplicate consumer groups");
  for (const group of groups) {
    assert.ok(Array.isArray(group.runtime), `runtime list required: ${group.name}`);
    assert.equal(new Set(group.runtime).size, group.runtime.length, `duplicate runtime: ${group.name}`);
    const inputs = [...group.files, ...group.companions ?? []].map((path, index) => ({
      path,
      emitted: (index < group.files.length ? basename(path) : group.companionNames?.[index - group.files.length] ?? basename(path)).replace(/\.mts$/u, ".mjs"),
    }));
    for (const input of inputs.filter(input => input.path.endsWith(".test.mts"))) {
      assert.ok(group.runtime.includes(input.emitted), `mandatory canonical runtime missing: ${input.path}`);
    }
    for (const runtime of group.runtime) assert.ok(inputs.some(input => input.emitted === runtime), `runtime has no input: ${group.name}/${runtime}`);
    if (group.nodeTests !== undefined) {
      assert.ok(Number.isSafeInteger(group.nodeTests) && group.nodeTests > 0, `invalid nodeTests: ${group.name}`);
      assert.equal(group.runtime.length, 1, `nodeTests requires exactly one executed program: ${group.name}`);
    }
    if (group.consumerIdentity) assert.ok(group.runtime.length > 0, `consumer identity requires execution: ${group.name}`);
  }
}
