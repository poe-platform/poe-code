import {expect, it, vi} from "vitest";
import {dump, restore, run} from "./index.js";

it.each([
  {expression: "input.label", expected: "kept"},
  {expression: "(await input)===input", expected: true}
])("restores an input outcome owned by completed execution: $expression", async ({expression, expected}) => {
  const input = Object.assign(Promise.resolve(7), {label: "kept"});
  Object.defineProperties(input, {then: {value: 0}, constructor: {value: undefined}});
  const source = `effect();return ${expression}`;
  const effect = vi.fn();
  const result = await run(source, {bindings: {input, effect}});
  expect(result).toMatchObject({ok: true, returnValue: expected});
  const snapshot = JSON.parse(await dump(result));
  expect(snapshot.execution).toBeDefined();
  expect(snapshot.replay.version).toBe(3);
  expect(snapshot.hostCalls).toContainEqual(expect.objectContaining({moduleId: "<inputs>", lifecycle: "settled"}));
  expect(snapshot.hostCalls.every((call: {outcome?: unknown}) => call.outcome === undefined)).toBe(true);
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: restore(JSON.parse(JSON.stringify(snapshot)), {source}), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: expected});
  expect(effect).toHaveBeenCalledOnce();
});

it.each([1, 2])("still requires outcomes in version %s replay snapshots", async version => {
  const input = Object.assign(Promise.resolve(7), {label: "kept"});
  const source = "return input.label";
  const result = await run(source, {bindings: {input}});
  const snapshot = result.snapshot;
  expect(snapshot.hostCalls?.[0]).toMatchObject({lifecycle: "settled"});
  expect(snapshot.hostCalls?.[0].outcome).toBeUndefined();
  snapshot.replay!.version = version as 1 | 2;
  await expect(run(source, {snapshot})).rejects.toThrow("Snapshot hostCalls[0].outcome is required");
});
