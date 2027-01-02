import {expect, it, vi} from "vitest";
import {run} from "../index.js";
import {isSandboxClosure} from "./values.js";

it.each(["sort", "toSorted"].flatMap(method => [false, true].map(callback => ({method, callback}))))(
  "uses numeric storage for $method merges (callback $callback)", async ({method, callback}) => {
    const result = await run(`const value=new Uint16Array([3,1,2]);return [value.${method},value,(a,b)=>a-b];`);
    const values = result.returnValue;
    if (!Array.isArray(values) || !isSandboxClosure(values[0])) throw new Error("Missing SDK sort");
    const hasOwn = Object.hasOwn;
    const lookup = vi.spyOn(Object, "hasOwn").mockImplementation((target, key) => {
      if (ArrayBuffer.isView(target) && ["0", "1", "2"].includes(String(key)))
        throw new Error("Sort consulted numeric property metadata");
      return hasOwn(target, key);
    });
    let output;
    try {
      output = await values[0].call(callback ? [values[2]] : [], {stack: [], thisValue: values[1]});
    } finally {lookup.mockRestore();}
    expect(Array.from(output as Uint16Array)).toEqual([1,2,3]);
    expect(output === values[1]).toBe(method === "sort");
    expect(Array.from(values[1] as Uint16Array)).toEqual(method === "sort" ? [1,2,3] : [3,1,2]);
  }
);
