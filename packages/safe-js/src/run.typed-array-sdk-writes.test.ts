import {expect, it, vi} from "vitest";
import {dump, run} from "./index.js";

it.each(["Uint8Array", "Float16Array", "BigInt64Array"])("keeps native SDK write coercion for restored %s results", async Native => {
  const source = `mark();return new ${Native}(1);`;
  let snapshot;
  for (let cycle = 0; cycle < 3; cycle++) {
    const mark = vi.fn();
    const result = await run(source, {snapshot, bindings: {mark}});
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected a typed array result");
    snapshot = JSON.parse(await dump(result));
    const value = result.returnValue as object;
    const next = Native === "BigInt64Array" ? 7n : 7;
    let conversions = 0;
    for (const key of ["-0", "-1", "1.5", "NaN", "Infinity", "1"])
      expect(Reflect.set(value, key, {valueOf() {conversions++;return next;}})).toBe(true);
    expect(conversions).toBe(6);
    const reason = new Error("coercion failed");
    expect(() => Reflect.set(value, "-1", {valueOf() {throw reason;}})).toThrow(reason);
    expect(() => Reflect.set(value, "-1", Symbol())).toThrow(TypeError);
    const receiver = {};
    expect(Reflect.set(value, "0", next, receiver)).toBe(true);
    expect(receiver).toEqual({0: next});
    expect(Reflect.get(value, "0")).toBe(Native === "BigInt64Array" ? 0n : 0);
    expect(mark).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
  }
});
