import {afterEach, expect, it, vi} from "vitest";
import {run} from "./run.js";
import {Scope} from "./interp/scope.js";

afterEach(() => vi.restoreAllMocks());

it.each([false, true])("does not copy scope bindings at every loop notification (entry point: %s)", async entryPoint => {
  const snapshot = vi.spyOn(Scope.prototype, "snapshot");
  const counts: number[] = [];
  for (const iterations of [1, 32]) {
    snapshot.mockClear();
    const body = `let total = 0; for (let i = 0; i < ${iterations}; i++) total += i; return total;`;
    const result = await run(entryPoint ? `export default () => {${body}};` : body,
      entryPoint ? {entryPointArgs: []} : {});
    expect(result).toMatchObject({ok: true, returnValue: iterations * (iterations - 1) / 2});
    counts.push(snapshot.mock.calls.length);
  }
  expect(counts[1]).toBe(counts[0]);
});
