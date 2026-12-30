import {expect, it} from "vitest";
import {Budget} from "./budget.js";
import {wrapCallerInjectedBindings} from "./host-bridge.js";

it.each([["x", {0: "x"}], [7, {}]])("preserves existing property enumeration for %s", (bindings, expected) => {
  expect(wrapCallerInjectedBindings(bindings as never, {budget: new Budget()})).toEqual(expected);
});

it("stops observing bindings when a value exceeds its admission budget", () => {
  const reads: string[] = [];
  const bindings = {
    get first() {reads.push("first"); return "too long";},
    get later() {reads.push("later"); return 1;}
  };
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({stringLength: 2})})).toThrow();
  expect(reads).toEqual(["first"]);
});

it("preserves the first conversion failure without reading later binding getters", () => {
  const reads: string[] = [];
  const bindings = {
    get first() {reads.push("first"); return {get value() {reads.push("nested"); return 1;}};},
    get later(): never {reads.push("later"); throw new Error("later getter failed");}
  };
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget()})).toThrow("accessor property");
  expect(reads).toEqual(["first"]);
});

it("interleaves binding descriptors and reads in caller key order", () => {
  const log: string[] = [];
  const target = {
    get first() {
      Object.defineProperty(target, "hidden", {enumerable: true});
      return 1;
    },
    hidden: 2,
    [Symbol("ignored")]: 3
  };
  Object.defineProperty(target, "hidden", {enumerable: false});
  const bindings = new Proxy(target, {
    ownKeys(value) {log.push("keys"); return Reflect.ownKeys(value);},
    getOwnPropertyDescriptor(value, key) {log.push(`descriptor:${String(key)}`); return Reflect.getOwnPropertyDescriptor(value, key);},
    get(value, key, receiver) {log.push(`get:${String(key)}`); return Reflect.get(value, key, receiver);}
  });
  expect(wrapCallerInjectedBindings(bindings, {budget: new Budget()})).toEqual({first: 1, hidden: 2});
  expect(log).toEqual(["keys", "descriptor:first", "get:first", "descriptor:hidden", "get:hidden"]);
});

it("keeps shared input identities and special binding names", () => {
  const shared = {value: 7};
  const fn = () => 9;
  const bindings = Object.assign(Object.create({inherited: 3}), {a: shared, b: shared, f: fn, g: fn});
  Object.defineProperty(bindings, "__proto__", {value: shared, enumerable: true});
  const copied = wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  expect(Object.keys(copied)).toEqual(["a", "b", "f", "g", "__proto__"]);
  expect(copied.a).toBe(copied.b);
  expect(copied.f).toBe(copied.g);
  expect(Object.hasOwn(copied, "__proto__")).toBe(true);
  expect(copied.__proto__).toBe(copied.a);
  expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
});
