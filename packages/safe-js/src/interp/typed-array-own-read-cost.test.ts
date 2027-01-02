import {expect, it, vi} from "vitest";
import {createOwnedTypedArray} from "./typed-array.js";
import {Float16Array} from "./float16-array.js";

it.each([Uint8Array, Uint16Array, Float16Array])("reads %s own elements without looking up native methods", Native => {
  const value = createOwnedTypedArray(Native, [[3, 7]]);
  const prototype = Object.getPrototypeOf(Uint8Array.prototype);
  const descriptor = Object.getOwnPropertyDescriptor;
  const read = vi.spyOn(Object, "getOwnPropertyDescriptor").mockImplementation((target, key) => {
    if (target === prototype && (key === "0" || key === "1"))
      throw new Error("Element read looked up a native method");
    return descriptor(target, key);
  });
  try {
    expect([value[0], value[1]]).toEqual([3, 7]);
    value[0] = 9;
    expect(value[0]).toBe(9);
  } finally {read.mockRestore();}
});
