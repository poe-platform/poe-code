import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["iterator", "generator", "string"].flatMap(kind => [false, true].map(extension => ({kind, extension}))))(
  "retains AggregateError $kind values at array admission (extension=$extension)", async ({kind, extension}) => {
    const values = kind === "iterator" ? `{
      [Symbol.iterator](){factories++;return this;},
      next(){nexts++;return {get done(){dones++;return nexts>4;},get value(){pull();reads++;return shared;}};},
      return(){closed++;return {done:true};}
    }` : kind === "generator" ? `{
      *[Symbol.iterator](){factories++;try {for(let i=0;i<4;i++){pull();reads++;yield shared;}}finally{closed++;}}
    }` : "'abcd'";
    const source = `mark();let factories=0,nexts=0,dones=0,reads=0,closed=0,messages=0,causes=0;
      const shared={},values=${values};
      const error=new AggregateError(values,{toString(){messages++;return 'message';}},{get cause(){causes++;return shared;}});
      return {name:error.name,message:error.message,brand:error instanceof AggregateError,
        cause:error.cause===shared,values:${kind === "string" ? "error.errors.join('')" : "error.errors.every(value=>value===shared)"},
        length:error.errors.length,factories,nexts,dones,reads,closed,messages,causes};`;
    const mark = vi.fn(), pull = vi.fn();
    let snapshot: RunSnapshot | undefined;
    for (let cycle = 0; cycle < 2; cycle++) {
      const execution = run(source, {snapshot, extensions: extension ? [] : undefined,
        budget: new Budget({arrayLength: 3}), bindings: {mark, pull}});
      await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "arrayLength", current: 4});
      expect(mark).toHaveBeenCalledOnce();
      expect(pull).toHaveBeenCalledTimes(kind === "string" ? 0 : 4);
      snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
      expect(snapshot?.execution).toBeDefined();
    }
    expect(await run(source, {snapshot, extensions: extension ? [] : undefined,
      budget: new Budget({arrayLength: 16}), bindings: {mark, pull}})).toMatchObject({ok: true, returnValue: {
        name: "AggregateError", message: "message", brand: true, cause: true,
        values: kind === "string" ? "abcd" : true, length: 4,
        factories: kind === "string" ? 0 : 1, nexts: kind === "iterator" ? 5 : 0,
        dones: kind === "iterator" ? 5 : 0, reads: kind === "string" ? 0 : 4,
        closed: kind === "generator" ? 1 : 0, messages: 1, causes: 1
      }});
    expect(mark).toHaveBeenCalledOnce();
    expect(pull).toHaveBeenCalledTimes(kind === "string" ? 0 : 4);
  }
);
