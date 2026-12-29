import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["WeakRef", "WeakMap", "WeakSet", "FinalizationRegistry"].flatMap(kind =>
  [false, true].map(registered => ({kind, registered}))))(
  "$kind validates symbols under small budgets with a populated registry (registered: $registered)", async ({kind, registered}) => {
    const operation = kind === "WeakRef" ? "new WeakRef(target).deref() === target"
      : kind === "WeakMap" ? "new WeakMap([[target, 1]]).get(target) === 1"
      : kind === "WeakSet" ? "new WeakSet([target]).has(target)"
      : "(registry.register(target, 1, target), registry.unregister(target))";
    const source = `
      for(let i=0;i<12;i++) Symbol.for("key"+i);
      const target=${registered ? "Symbol.for" : "Symbol"}("key11");
      const registry=new FinalizationRegistry(()=>{});
      mark(); try {return [true, ${operation}];} catch(error) {return [false, error instanceof TypeError];}
    `;
    const entered=Promise.withResolvers<void>();
    const original=run(source,{bindings:{mark:()=>entered.resolve()}});
    try {
      await entered.promise;
      await original.pause();
      let snapshot: RunSnapshot=JSON.parse(await dump(original));
      let result;
      const mark=vi.fn();
      for(let slice=0;slice<12;slice++) {
        const execution=run(source,{snapshot,bindings:{mark},budget:new Budget({maxSteps:10})});
        try {result=await execution;break;}
        catch(error) {expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
        snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
      }
      expect(result).toMatchObject({ok:true,returnValue:[!registered,true]});
      expect(mark).not.toHaveBeenCalled();
    } finally {
      original.resume();
      expect(await original).toMatchObject({ok:true,returnValue:[!registered,true]});
    }
  }
);
