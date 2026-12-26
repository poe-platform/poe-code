import {expect, it, vi} from "vitest";
import {run} from "./run.js";
import {dump} from "./dump.js";
import {restore} from "./restore.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each([{width: 0, lazy: false}, {width: 10, lazy: false}, {width: 0, lazy: true}].flatMap(shape =>
  ["disjoint", "dependent", "throw"].map(kind => ({...shape, kind}))))(
  "resumes the active traversal before a $kind dynamic import (extra dependencies=$width, lazy=$lazy)", async ({width, kind, lazy}) => {
    const extra = Array.from({length: width}, (_, i) => "m"+i);
    const body = `${extra.map(id => `import "${id}";`).join("\n")}
      import "a"; import {value} from "b"; import {record} from "host";
      record("entry"); let answer;
      try {answer=(await globalThis.pending).value;} catch(e) {answer=e.message;}
      record("after"); export const result=[value,answer];`;
    const source = lazy ? 'export const result=(await import("lazy")).result;' : body;
    const sources: Record<string, string> = {
      lazy: body,
      ...Object.fromEntries(extra.map(id => [id, "export const value=1;"])),
      a: 'import {record} from "host"; record("a"); globalThis.pending=import("dyn");',
      b: 'import {mark,record} from "host"; let total=0; for(let i=0;i<200;i++)total+=i; mark(); record("b"); export const value=total;',
      dyn: kind === "throw" ? 'throw new Error("dyn-fail");'
        : `${kind === "dependent" ? 'import {value as b} from "b";' : ''}
          import {record} from "host"; record("dyn"); export const value=${kind === "dependent" ? 'b+1' : '5'};`
    };
    const expected = [19900, kind === "throw" ? "dyn-fail" : kind === "dependent" ? 19901 : 5];
    const events = ["b", "entry", ...(kind === "throw" ? [] : ["dyn"]), "after"];
    const resolver = (id: string) => ({id, source: sources[id]!});
    let ready!: () => void;
    const entered = new Promise<void>(resolve => {ready=resolve;});
    const originalEvents: string[] = [];
    const original = run(source, {sourceType: "module", filename: "entry", sourceResolver: resolver,
      modules: {host: {mark: declareHostOperation(ready, "re-issue"), record: (event: string) => originalEvents.push(event)}}});
    let checkpoint: string;
    try {await entered; await original.pause(); checkpoint=await dump(original);}
    finally {original.resume(); expect(await original).toMatchObject({ok: true, returnValue: {result: expected}});}
    expect(originalEvents).toEqual(["a", ...events]);
    const mark = vi.fn(() => {throw new Error("Completed module prefix repeated");});
    const resumedEvents: string[] = [];
    expect(await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}), sourceResolver: resolver,
      modules: {host: {mark: declareHostOperation(mark, "re-issue"), record: (event: string) => resumedEvents.push(event)}}}))
      .toMatchObject({ok: true, returnValue: {result: expected}});
    expect(resumedEvents).toEqual(events);
    expect(mark).not.toHaveBeenCalled();
  }, 3000
);

it.each(["started", "dfsAncestor"])("rejects an evaluation stack missing its %s state", async field => {
  const source = "export const value=1;";
  const execution = run(source, {sourceType: "module", filename: "entry"});
  expect(await execution).toMatchObject({ok: true});
  const checkpoint = JSON.parse(await dump(execution));
  const graph = (Object.values(checkpoint.heap) as Array<{kind: string; entry: string; evaluationStack: string[];
    records: Array<Record<string, unknown>>}>).find(node => node.kind === "source-module-graph")!;
  graph.evaluationStack = [graph.entry];
  const entry = graph.records.find(record => record.id === graph.entry)!;
  if (field === "started") {entry.started=false; delete entry.dfsIndex; delete entry.dfsAncestor;}
  else delete entry.dfsAncestor;
  expect(() => restore(checkpoint, {source})).toThrow("Invalid module evaluation stack");
});
