import {expect, it, vi} from "vitest";
import {createOwnedTypedArray, isNumericTypedArray, typedArrayProperties} from "./typed-array.js";
import {Float16Array} from "./float16-array.js";

it.each([
  {Native: Uint8Array, initial: 1, next: 9},
  {Native: Uint16Array, initial: 1, next: 900},
  {Native: Float16Array, initial: 1.5, next: 2.5},
  {Native: BigInt64Array, initial: 1n, next: 9n}
])("writes $Native.name elements without rebuilding metadata descriptors", ({Native, initial, next}) => {
  const value = createOwnedTypedArray(Native, [[initial, initial]]);
  const define = Reflect.defineProperty;
  const spy = vi.spyOn(Reflect, "defineProperty").mockImplementation((target, key, descriptor) => {
    if (isNumericTypedArray(target) && (key === "0" || key === "1"))
      throw new Error("Element write rebuilt a metadata descriptor");
    return define(target, key, descriptor);
  });
  try {
    value[0] = next;
    expect(Reflect.set(value, "1", next)).toBe(true);
    expect([value[0], value[1]]).toEqual([next, next]);
    expect(typedArrayProperties(value)).toEqual([]);
  } finally {spy.mockRestore();}
});

it("preserves a borrowed indexed write's receiver", () => {
  const value = createOwnedTypedArray(Uint8Array, [[1, 2]]);
  const other = {};
  expect(Reflect.set(value, "0", 9, other)).toBe(true);
  expect(other).toEqual({0: 9});
  expect([value[0], value[1]]).toEqual([1, 2]);
  expect(Reflect.set(value, "0", 9, Object.freeze({}))).toBe(false);
});

it("coerces invalid numeric writes and tracks ordinary metadata", () => {
  const value = createOwnedTypedArray(Uint8Array, [[1, 2]]);
  let conversions = 0;
  for (const key of ["-0", "-1", "1.5", "NaN", "Infinity", "2"])
    expect(Reflect.set(value, key, {valueOf() {conversions++;return 7;}})).toBe(true);
  expect(conversions).toBe(6);
  expect([value[0], value[1]]).toEqual([1, 2]);
  expect(typedArrayProperties(value)).toEqual([]);
  expect(Reflect.set(value, "01", 8)).toBe(true);
  expect(typedArrayProperties(value).map(([key]) => key)).toEqual(["01"]);
  expect(Reflect.get(value, "01")).toBe(8);
});

it("rechecks resized storage after indexed value coercion", () => {
  const buffer = new ArrayBuffer(2, {maxByteLength: 4});
  const value = createOwnedTypedArray(Uint8Array, [buffer]);
  expect(Reflect.set(value, "0", {valueOf() {buffer.resize(0);return 7;}})).toBe(true);
  buffer.resize(2);
  expect(value[0]).toBe(0);
  const fixed = createOwnedTypedArray(Uint8Array, [2]);
  Object.preventExtensions(fixed);
  fixed[0] = 9;
  expect(fixed[0]).toBe(9);
  expect(Reflect.set(fixed, "extra", 7)).toBe(false);
});
