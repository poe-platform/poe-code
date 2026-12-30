import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it("retains dependency preparation through the public run API", async () => {
  const maxSteps = 5;
  const source = "import {x} from 'dep';export const result=x";
  const resolutions: string[] = [];
  let snapshot: RunSnapshot | undefined;
  let previous: string | undefined;
  for (let slice = 0; slice < 200; slice++) {
    const task = run(source, {sourceType: "module", filename: "entry", snapshot, budget: new Budget({maxSteps}),
      sourceResolver: specifier => {resolutions.push(specifier); return {id: "dep", source: "export const x=/a/.source"};}});
    try {
      expect(await task).toMatchObject({ok: true, returnValue: {result: "a"}});
      expect(resolutions).toEqual(["dep"]);
      return;
    } catch (error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    const text = await dump(task, {onFailure: "checkpoint"});
    expect(text, "Each preparation slice must advance").not.toBe(previous);
    previous = text;
    snapshot = JSON.parse(text);
  }
  throw new Error("Dependency preparation made no progress");
});

it("retains a dynamic import while its dependency compiler is suspended", async () => {
  const source = "const m=await import('dep');export const result=m.x";
  const resolutions: string[] = [];
  const sourceResolver = (id: string) => {
    resolutions.push(id);
    return {id, source: id === "dep" ? "import {x} from 'leaf';export {x}" : "export const x=42"};
  };
  const task = run(source, {sourceType: "module", filename: "entry", budget: new Budget({maxSteps: 130}), sourceResolver});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const graph = Object.values(snapshot.heap).find((node: any) => node.kind === "source-module-graph") as any;
  expect(graph.preparing).toBeDefined();
  expect(graph.imports).toHaveLength(1);
  for (let slice = 0; slice < 2; slice++) {
    const resumed = run(source, {snapshot, sourceResolver, budget: new Budget({maxSteps: 5})});
    await expect(resumed).rejects.toMatchObject({budget: "steps"});
    const next = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
    expect(next).not.toEqual(snapshot);
    snapshot = next;
  }
  expect(await run(source, {snapshot, sourceResolver, budget: new Budget()})).toMatchObject({ok: true, returnValue: {result: 42}});
  expect(resolutions).toEqual(["dep", "leaf"]);
});
