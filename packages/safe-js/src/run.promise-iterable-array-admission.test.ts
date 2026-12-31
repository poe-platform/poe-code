import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["all", "allSettled", "race", "any"].flatMap(method => [false, true].map(extension => ({method, extension}))))(
  "retains Promise.$method iterable entries at array admission (extension=$extension)", async ({method, extension}) => {
    const source = `mark();let factories=0,nexts=0,reads=0,closed=0;
      const shared={},iterable={
        [Symbol.iterator](){factories++;return this;},
        next(){nexts++;return {done:nexts>4,get value(){pull();reads++;return ${method === "any" ? "Promise.reject(shared)" : "shared"};}};},
        return(){closed++;return {done:true};}
      };
      let values,brand=true;
      try {values=await Promise.${method}(iterable);}catch(error){brand=error instanceof AggregateError;values=error.errors;}
      return {factories,nexts,reads,closed,brand,
        aliases:${method === "race" ? "values===shared" : method === "allSettled" ? "values.every(entry=>entry.status==='fulfilled'&&entry.value===shared)" : "values.every(value=>value===shared)"},
        length:${method === "race" ? "1" : "values.length"}};`;
    const mark = vi.fn(), pull = vi.fn();
    const execution = run(source, {extensions: extension ? [] : undefined,
      budget: new Budget({arrayLength: 3}), bindings: {mark, pull}});
    await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "arrayLength", current: 4});
    expect(mark).toHaveBeenCalledOnce();
    expect(pull).toHaveBeenCalledTimes(4);
    const snapshot: RunSnapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    for (let cycle = 0; cycle < 2; cycle++) expect(await run(source, {snapshot, extensions: extension ? [] : undefined,
      budget: new Budget({arrayLength: 16}), bindings: {mark, pull}})).toMatchObject({ok: true, returnValue: {
        factories: 1, nexts: 5, reads: 4, closed: 0, brand: true, aliases: true, length: method === "race" ? 1 : 4
      }});
    expect(mark).toHaveBeenCalledOnce();
    expect(pull).toHaveBeenCalledTimes(4);
  }
);
