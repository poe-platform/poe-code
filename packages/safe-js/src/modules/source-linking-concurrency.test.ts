import {expect, it, vi} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {createModuleEnvironment} from "./registry.js";
import {SourceModuleGraph} from "./source-graph.js";

it("shares linking completion across concurrent imports of the same module", async () => {
  const budget = new Budget();
  const graph = new SourceModuleGraph({budget, scope: new Scope(),
    modules: createModuleEnvironment(undefined, {budget}),
    resolver: id => ({id, source: id === "entry" ? "import {b} from 'dep';export const a=b" : "export const b=2"})});
  const execute = graph["execute"].bind(graph);
  let release!: () => void, entered!: () => void;
  const delay = new Promise<void>(resolve => {release = resolve;});
  const waiting = new Promise<void>(resolve => {entered = resolve;});
  const spy = vi.spyOn(graph as any, "execute").mockImplementation(async (...args: any[]) => {
    const [record, phase] = args;
    if (record.id === "dep" && phase === "link") {entered(); await delay;}
    return execute(record, phase);
  });
  try {
    const results = Promise.allSettled([graph.import("entry", "root"), graph.import("entry", "root")]);
    await waiting;
    await new Promise<void>(resolve => setImmediate(resolve));
    release();
    const settled = await results;
    expect(settled).toMatchObject([
      {status: "fulfilled", value: {a: 2}}, {status: "fulfilled", value: {a: 2}}
    ]);
    if (settled[0].status === "fulfilled" && settled[1].status === "fulfilled")
      expect(settled[0].value).toBe(settled[1].value);
  } finally {release(); spy.mockRestore(); graph.close();}
});

it("discards unfinished linking cursors after a permanent import error", async () => {
  const budget = new Budget();
  const graph = new SourceModuleGraph({budget, scope: new Scope(),
    modules: createModuleEnvironment({hostMod: {value: 1}}, {budget}),
    resolver: () => ({id: "bad", source: "import {missing} from 'hostMod'"})});
  try {
    await expect(graph.import("bad", "root")).rejects.toThrow(SyntaxError);
    const steps = budget.stepsUsed;
    await expect(graph.import("bad", "root")).rejects.toThrow(SyntaxError);
    expect(budget.stepsUsed).toBeGreaterThan(steps);
    expect(graph.snapshot().linking).toBeUndefined();
    expect(graph.snapshot().resolutions).toBeUndefined();
    expect(graph.snapshot().namespaces).toBeUndefined();
  } finally {graph.close();}
});
