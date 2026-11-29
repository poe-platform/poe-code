import { expect, it } from "vitest";
import { createRecordSnapshot } from "./model.js";

const limits = { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 2, operations: 20 };

it.each(["workbookNodes", "workbookTextBytes", "workbookDepth"] as const)("forks preserve %s admission without sharing later charges", key => {
  const metadata = { name: "😀Data", rows: [{ index: 0, hidden: true }] };
  const cell = { row: 0, column: 0, value: { kind: "string", value: "é" } };
  for (let budget = 0; budget < 90; budget++) {
    const config = { ...limits, [key]: budget };
    const base = createRecordSnapshot(config);
    try { base(metadata); } catch { continue; }
    const first = base.fork(), second = base.fork();
    // A later charge in one fork (or its parent) must not change its siblings.
    try { base("extra".repeat(100)); } catch { /* deliberately exhausted */ }
    for (const copy of [first, second]) {
      const reference = createRecordSnapshot(config); reference(metadata);
      for (let index = 0; index < 3; index++) {
        let failure: string | undefined;
        try { reference(cell, 4); } catch (error) { failure = (error as Error).message; }
        if (failure) expect(() => copy(cell, 4)).toThrow(failure);
        else expect(copy(cell, 4)).toEqual(cell);
      }
    }
  }
});

it("forks retain ownership and reject accessors, cycles and nonfinite values", () => {
  const base = createRecordSnapshot(limits); base({ metadata: "owned" });
  const copy = base.fork(), supplied = { nested: { value: 1 } };
  const owned = copy(supplied); supplied.nested.value = 2;
  expect(owned.nested.value).toBe(1); expect(Object.isFrozen(owned.nested)).toBe(true);
  let reads = 0;
  expect(() => base.fork()({ get value() { reads++; return 1; } })).toThrow("accessor");
  expect(reads).toBe(0);
  const cyclic: { self?: unknown } = {}; cyclic.self = cyclic;
  expect(() => base.fork()(cyclic)).toThrow("Cyclic");
  expect(() => base.fork()(Infinity)).toThrow("Nonfinite");
});

it("shares repeated metadata and reuses owned snapshots without retaining mutable inputs", () => {
  const style = { format: "é😀", nested: { width: -0 } };
  const supplied = { columns: [{ index: 0, style }, { index: 1, style }] };
  const copy = createRecordSnapshot(limits);
  const owned = copy(supplied);
  expect(owned.columns[0]!.style).toBe(owned.columns[1]!.style);
  expect(createRecordSnapshot(limits)(owned)).toBe(owned);
  expect(copy({ columns: owned.columns }).columns).toBe(owned.columns);
  style.nested.width = 42;
  expect(Object.is(owned.columns[0]!.style.nested.width, -0)).toBe(true);
  expect(copy(supplied).columns[0]!.style.nested.width).toBe(42);
  expect(copy.fork()(supplied).columns[0]!.style.nested.width).toBe(42);
});

it.each(["workbookNodes", "workbookTextBytes", "workbookDepth"] as const)("charges reused metadata against the same %s budget", key => {
  const style = { name: "é😀", nested: { width: 12 } };
  const shared = { columns: [{ style }, { style }] };
  const independent = JSON.parse(JSON.stringify(shared));
  const owned = createRecordSnapshot(limits)(shared);
  for (let budget = 0; budget < 120; budget++) {
    const config = { ...limits, [key]: budget };
    for (const value of [shared, owned, { columns: owned.columns }]) {
      let failure: string | undefined;
      try { createRecordSnapshot(config)(independent, 3); } catch (error) { failure = (error as Error).message; }
      const copy = createRecordSnapshot(config);
      if (failure) expect(() => copy(value, 3)).toThrow();
      else expect(copy(value, 3)).toEqual(independent);
    }
  }
});

it("checks the full depth of a reused subtree at each location", () => {
  const nested = { value: "x" };
  const owned = createRecordSnapshot(limits)(nested);
  for (const value of [nested, owned]) {
    expect(() => createRecordSnapshot({ ...limits, workbookDepth: 3 })({ first: value, deeper: { again: value } })).not.toThrow();
    expect(() => createRecordSnapshot({ ...limits, workbookDepth: 2 })({ first: value, deeper: { again: value } })).toThrow("depth");
  }
});

it("does not trust caller-frozen objects or their mutable children", () => {
  const child = { value: 1 }, frozen = Object.freeze({ child });
  const copy = createRecordSnapshot(limits), owned = copy(frozen);
  child.value = 2;
  expect(copy(frozen).child.value).toBe(2);
  expect(owned.child.value).toBe(1);
  expect(() => copy(Object.freeze({ get value() { throw new Error("invoked"); } }))).toThrow("accessor");
});

it("charges the owned shape after omitting undefined properties", () => {
  const owned = createRecordSnapshot(limits)({ omitted: undefined, value: "x" });
  expect(createRecordSnapshot({ ...limits, workbookNodes: 3, workbookTextBytes: 6 })(owned)).toEqual({ value: "x" });
  expect(() => createRecordSnapshot({ ...limits, workbookNodes: 3 })({ omitted: undefined, value: "x" })).toThrow("nodes");
});

it("rejects shared graphs whose logical accounting exceeds exact integer precision", () => {
  let graph: object = { value: "x" };
  for (let depth = 0; depth < 54; depth++) graph = [graph, graph];
  expect(() => createRecordSnapshot({ ...limits, workbookNodes: Infinity, workbookTextBytes: Infinity })({ graph, tail: { value: "budgeted" } })).toThrow("limit exceeded");
});
