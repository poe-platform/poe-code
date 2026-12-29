import { expect, test, vi } from "vitest";

vi.mock("./render.js", () => { throw new Error("common loaded rendering"); });
vi.mock("./command.js", () => { throw new Error("common loaded layout commands"); });
vi.mock("@poe-code/graphviz-ast", () => { throw new Error("common loaded graph implementation"); });

test("common exposes bounded I/O and command helpers without graph implementation", async () => {
  const common = await import("./common.js");
  expect(Object.keys(common).sort()).toEqual([
    "UsageError", "diagnostic", "inputReader", "output", "plugin", "settings"
  ]);
  expect(common.settings({ limits: { maxInputBytes: 7 } }).maxInputBytes).toBe(7);
  expect(common.settings({ limits: { maxInputBytes: Infinity } }).maxInputBytes).toBe(Infinity);
  expect(() => common.settings({ limits: { maxInputBytes: -1 } })).toThrow(RangeError);
});
