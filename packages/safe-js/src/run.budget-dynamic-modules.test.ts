import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "async generator", first: 5, steps: 5,
    source: "async function* gen(){const m=await import('dep');yield m.x}const g=gen();export const result=(await g.next()).value", result: 10,
    sources: {dep: "export const x=10"}},
  {name: "nested", first: 130, steps: 5, source: "const m=await import('dep');export const result=m.x", result: 42,
    sources: {dep: "import {x} from 'leaf';export {x}", leaf: "export const x=42"}},
  {name: "concurrent", first: 160, steps: 7, source: "const [a,b]=await Promise.all([import('dep1'),import('dep2')]);export const result=a.x+b.x", result: 2,
    sources: {dep1: "export const x=1", dep2: "export const x=1"}},
  ...[3, 5].map(steps => ({name: `concurrent with ${steps} steps`, first: steps === 3 ? 159 : 160, steps,
    source: "const [a,b]=await Promise.all([import('dep1'),import('dep2')]);export const result=a.x+b.x", result: 2,
    sources: {dep1: "export const x=1", dep2: "export const x=1"}})),
  {name: "concurrent completed effects", first: 160, steps: 7,
    source: "const [a,b]=await Promise.all([import('dep1'),import('dep2')]);export const result=a.x+b.x", result: 2,
    sources: {dep1: "record('dep1');export const x=1", dep2: "record('dep2');export const x=1"}, effects: ["dep1", "dep2"]},
  {name: "concurrent syntax failure", first: 160, steps: 5,
    source: "const [a,b]=await Promise.allSettled([import('dep1'),import('dep2')]);export const result=a.value.x+':'+b.reason.name", result: "1:SyntaxError",
    sources: {dep1: "export const x=1", dep2: "export const = ;"}},
  {name: "concurrent denied resolution", first: 160, steps: 5,
    source: "const [a,b]=await Promise.allSettled([import('dep1'),import('dep2')]);export const result=a.value.x+':'+b.reason.name", result: "1:TypeError",
    sources: {dep1: "export const x=1"}},
  {name: "completed callback beside denied resolution", first: 160, steps: 5,
    source: "const [a,b]=await Promise.allSettled([import('dep1').then(m=>{record('handled');return m}),import('dep2')]);export const result=a.value.x+':'+b.reason.name",
    result: "1:TypeError", sources: {dep1: "export const x=1"}, effects: ["handled"]},
  {name: "concurrent syntax failure with status access", first: 160, steps: 7,
    source: "const settled=await Promise.allSettled([import('good'),import('bad')]);export const result=[settled[0].status,settled[0].value?.x,settled[1].status,settled[1].reason?.name]",
    result: ["fulfilled", 7, "rejected", "SyntaxError"], sources: {good: "export const x=7", bad: "export const = ;"}},
  {name: "failed import before completed host module effect", first: 160, steps: 5,
    source: "const [a,b]=await Promise.allSettled([import('bad'),import('good')]);export const result=[a.status,a.reason?.name,b.status,b.value?.x]",
    result: ["rejected", "SyntaxError", "fulfilled", 42],
    sources: {bad: "export const = ;", good: "import {mark} from 'host';mark('good');export const x=42"}, effects: ["good"], host: true},
  {name: "shared concurrent", first: 180, steps: 7, source: "const [a,b,c]=await Promise.all([import('shared'),import('shared'),import('other')]);export const result=a===b&&a.x+c.x", result: 2,
    sources: {shared: "export const x=1", other: "export const x=1"}}
])("resumes $name dynamic module evaluation across repeated budget slices", async testCase => {
  const {source, sources, first, steps, result} = testCase;
  const effects: string[] = [];
  let snapshot: RunSnapshot | undefined, previous: string | undefined;
  const resolutions: string[] = [];
  for (let slice = 0; slice < 100; slice++) {
    const task = run(source, {sourceType: "module", filename: "entry", snapshot, bindings: {record: (id: string) => {effects.push(id);}},
      modules: "host" in testCase ? {host: {mark: (id: string) => {effects.push(id);}}} : undefined, budget: new Budget({maxSteps: slice === 0 ? first : steps}),
      sourceResolver: id => {resolutions.push(id); const source = sources[id as keyof typeof sources]; return source === undefined ? undefined : {id, source};}});
    try {
      expect(await task).toMatchObject({ok: true, returnValue: {result}});
      expect(new Set(resolutions).size).toBe(resolutions.length);
      expect(effects).toEqual("effects" in testCase ? testCase.effects : []);
      return;
    } catch (error) {expect(error).toMatchObject({budget: "steps"});}
    const text = await dump(task, {onFailure: "checkpoint"});
    expect(text === previous, "Each module slice must advance").toBe(false);
    previous = text;
    snapshot = JSON.parse(text);
  }
  throw new Error("Dynamic module evaluation made no progress");
});
