import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["dataSize", "arrayLength"].flatMap(budget => [false, true].map(growable => ({budget, growable}))))(
  "recovers SharedArrayBuffer allocation after repeated $budget failures (growable=$growable)", async ({budget, growable}) => {
    const source = `effect();let log='';
      function Target(){}Target.prototype=SharedArrayBuffer.prototype;
      const target=new Proxy(Target,{get(t,k,r){if(k==='prototype')log+='p';return Reflect.get(t,k,r);}});
      const length={valueOf(){log+='l';return 20000;}};
      const options={get maxByteLength(){log+='o';return ${growable ? "{valueOf(){log+='m';return 40000;}}" : "undefined"};}};
      const result=Reflect.construct(SharedArrayBuffer,[length,options],target);
      return [result.byteLength,result.maxByteLength,result.growable,Object.getPrototypeOf(result)===Target.prototype,log];`;
    const effect = vi.fn();
    let snapshot: RunSnapshot | undefined;
    for (let failure = 0; failure < 2; failure++) {
      const task = run(source, {snapshot, bindings:{effect}, budget:new Budget({[budget]:10000})});
      await expect(task).rejects.toMatchObject({code:"budgetExceeded", budget});
      expect(effect).toHaveBeenCalledOnce();
      snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
      expect(snapshot!.execution).toBeDefined();
      const heap = snapshot!.heap as Record<string, any>;
      const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "SharedArrayBuffer.create");
      expect(heap[frame.state.id].entries.phase).toBe("allocate");
      expect(heap[frame.state.id].entries.result).toBeUndefined();
    }
    for (let cycle = 0; cycle < 2; cycle++)
      expect(await run(source, {snapshot, bindings:{effect}, budget:new Budget({dataSize:100000,arrayLength:100000})}))
        .toMatchObject({ok:true, returnValue:[20000,growable ? 40000 : 20000,growable,true,growable ? "lomp" : "lop"]});
    expect(effect).toHaveBeenCalledOnce();
  }
);
